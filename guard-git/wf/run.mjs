// SPDX-License-Identifier: Apache-2.0
// What the workflow commands share: child processes, the test lock, scratch directories (GUARD-036), the shell check (GUARD-039) and Vitest's output (GUARD-047).
// The only module of the commands that reads the environment (GUARD-010).
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { escapeForLog } from "../log.mjs";

/** The variables a child process inherits, those that are set. */
function inherited() {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    USER: process.env.USER,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    LC_COLLATE: process.env.LC_COLLATE,
    LC_CTYPE: process.env.LC_CTYPE,
    LC_MESSAGES: process.env.LC_MESSAGES,
    LC_MONETARY: process.env.LC_MONETARY,
    LC_NUMERIC: process.env.LC_NUMERIC,
    LC_TIME: process.env.LC_TIME,
    TERM: process.env.TERM,
    NO_COLOR: process.env.NO_COLOR,
    CI: process.env.CI,
    SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
    SSH_AGENT_PID: process.env.SSH_AGENT_PID,
    GPG_TTY: process.env.GPG_TTY,
    GNUPGHOME: process.env.GNUPGHOME,
    GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
    GIT_CONFIG_SYSTEM: process.env.GIT_CONFIG_SYSTEM,
    GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM,
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
    GH_TOKEN: process.env.GH_TOKEN,
    GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_HOST: process.env.GH_HOST,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    WF_TEST_LOCK: process.env.WF_TEST_LOCK,
  };
  for (let i = 0; i < Number(env.GIT_CONFIG_COUNT ?? 0); i++) {
    env[`GIT_CONFIG_KEY_${i}`] = process.env[`GIT_CONFIG_KEY_${i}`];
    env[`GIT_CONFIG_VALUE_${i}`] = process.env[`GIT_CONFIG_VALUE_${i}`];
  }
  return env;
}

/** Variables no child process gets from a command: they move git to another repository, or make Bun run other code. */
const FORBIDDEN =
  /^(?:GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|GIT_CONFIG_PARAMETERS|BUN_OPTIONS|BUN_INSPECT.*)$/;

/** In `fn` of withTestLock, `{ dir, held }`: the lock's directory, and whether `fn` is still running. */
const lock = new AsyncLocalStorage();

/**
 * The environment of a child process, built by name, with `extra` added (an `undefined` value removes a variable). Throws on a
 * variable in FORBIDDEN, or when the git configuration it would pass names `core.hooksPath`.
 */
export function childEnv(extra = {}) {
  for (const name of Object.keys(extra)) {
    if (FORBIDDEN.test(name))
      throw new Error(`a child process may not be given ${name}`);
  }
  const holding = lock.getStore();
  const env = Object.fromEntries(
    Object.entries({
      ...inherited(),
      ...(holding?.held ? { WF_TEST_LOCK: holding.dir } : {}),
      ...extra,
      DO_NOT_TRACK: "1",
    }).filter(([, value]) => value !== undefined),
  );
  for (const [name, value] of Object.entries(env)) {
    if (
      name.startsWith("GIT_CONFIG_KEY_") &&
      value.toLowerCase() === "core.hookspath"
    )
      throw new Error(`${name} names core.hooksPath, which no command may set`);
  }
  return env;
}

/** The commands `run` is waiting for, each `{ pid, group, seen }`: `group` is its own process group, if it has one. */
const trees = new Set();
/** The signals this process passes on to its commands. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
/**
 * Holds the signals in SIGNALS, so that what a command has begun can be undone: `arrived()` is the last one that came,
 * and `release()` stops holding them and raises it again.
 */
export function holdSignals() {
  let arrived;
  const hold = (signal) => {
    arrived = signal;
  };
  for (const signal of SIGNALS) process.on(signal, hold);
  return {
    arrived: () => arrived,
    release() {
      for (const signal of SIGNALS) process.off(signal, hold);
      if (arrived !== undefined) process.kill(process.pid, arrived);
    },
  };
}
/** How long a command may take to leave after a signal, before SIGKILL. */
const GRACE = 5000;
/** How long a signal is taken to arrive again: a Ctrl-C can reach a process through its parent as well. */
const ECHO = 1000;
let watching = false;
let dying = false;

/**
 * The running processes of a tree: the command, its process group, and every descendant of those and of the ones found
 * before. Also this process's own group.
 */
function members(tree) {
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,stat="], {
    env: { ...childEnv() },
    encoding: "utf8",
    maxBuffer: 1 << 26,
    timeout: 2000,
    killSignal: "SIGKILL",
  });
  if (ps.status !== 0) throw new Error("cannot list processes with ps");
  const rows = ps.stdout.split("\n").flatMap((line) => {
    const [pid, ppid, pgid, stat] = line.trim().split(/\s+/);
    // A zombie has ended, and its children are no longer its own.
    if (stat === undefined || stat.startsWith("Z")) return [];
    return [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid) }];
  });
  const own = rows.find((r) => r.pid === process.pid)?.pgid;
  const found = new Map();
  let before;
  do {
    before = found.size;
    for (const r of rows) {
      const { pid, ppid, pgid } = r;
      if (pid === process.pid || found.has(pid)) continue;
      if (
        pgid === tree.group ||
        tree.seen.has(pid) ||
        tree.seen.has(ppid) ||
        found.has(ppid)
      )
        found.set(pid, r);
    }
  } while (found.size > before);
  tree.seen = new Set(found.keys());
  return { all: [...found.values()], own };
}

function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
      // It has ended.
    }
  }
}

const nap = (ms) =>
  void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** What is the tree's without asking `ps`: the command, and its own process group. */
const roots = (tree) =>
  tree.group === undefined ? [tree.pid] : [tree.pid, -tree.group];

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * SIGKILLs a whole tree, stopped first so that it can't start more while it is read, and returns when it is gone. When `ps`
 * fails, SIGKILLs the roots and what was stopped.
 */
function killTree(tree) {
  const stopped = new Set();
  try {
    for (;;) {
      stopped.clear();
      for (;;) {
        const fresh = members(tree)
          .all.map((r) => r.pid)
          .filter((pid) => !stopped.has(pid));
        if (fresh.length === 0) break;
        signalAll(fresh, "SIGSTOP");
        for (const pid of fresh) stopped.add(pid);
      }
      if (stopped.size === 0) return;
      signalAll(stopped, "SIGKILL");
      nap(20);
    }
  } catch {
    signalAll([...stopped, ...roots(tree)], "SIGKILL");
  }
}

/** Passes `signal` to a tree as a terminal would, to its process group only. */
function forward(tree, signal) {
  try {
    const { all, own } = members(tree);
    const group = tree.group ?? own;
    signalAll(
      all.filter((r) => r.pgid === group).map((r) => r.pid),
      signal,
    );
  } catch {
    signalAll([tree.group === undefined ? tree.pid : -tree.group], signal);
  }
}

function remains(tree) {
  try {
    return members(tree).all.length > 0;
  } catch {
    return roots(tree).some(alive);
  }
}

/** Forwards `signal` and resolves when the tree is gone. What is left after GRACE, or at a second signal, is killed. */
async function interrupt(tree, signal) {
  forward(tree, signal);
  const deadline = Date.now() + GRACE;
  while (remains(tree)) {
    if (tree.force || Date.now() > deadline) return killTree(tree);
    await new Promise((done) => setTimeout(done, 50));
  }
}

/** Ends the commands, then dies of the signal, unless someone else handles it. */
function onSignal(signal) {
  // Read first: a `once` handler is gone by the time it has run.
  const handled = process.listenerCount(signal) > 1;
  const now = Date.now();
  const ends = [...trees].map((tree) => {
    if (tree.first === undefined) {
      tree.first = { signal, at: now };
      tree.ending = interrupt(tree, signal);
    } else if (tree.first.signal !== signal || now - tree.first.at > ECHO) {
      tree.force = true;
    }
    return tree.ending;
  });
  if (handled) return;
  dying = true;
  void Promise.allSettled(ends).then(() => {
    removeScratch();
    process.off(signal, onSignal);
    process.kill(process.pid, signal);
  });
}

function onExit() {
  for (const tree of trees) killTree(tree);
  removeScratch();
}

function watch() {
  if (watching) return;
  watching = true;
  process.on("exit", onExit);
  // Ahead of the other handlers, to see which there are.
  for (const signal of SIGNALS) process.prependListener(signal, onSignal);
}

/**
 * Runs `cmd` without a shell and resolves `{ code, signal, stdout, stderr }`, whatever the exit code; rejects when it can't be
 * started. `env` is added to childEnv(); `log` is a file that receives stdout and stderr as they arrive. After `timeout`
 * milliseconds, and on a signal in SIGNALS, the whole process tree is ended before this resolves; after a timeout `code` is null. When `log` can't be written, ends the tree and rejects. With a `timeout` or under
 * the test lock the command has a process group of its own.
 */
export function run(cmd, args = [], options = {}) {
  const { cwd, input, env, log, timeout } = options;
  return new Promise((resolve, reject) => {
    if (dying) return;
    watch();
    const fail = (e) =>
      reject(new Error(`cannot run ${show(cmd)}: ${escapeForLog(e.message)}`));
    const childVariables = childEnv(env);
    const fd = log === undefined ? undefined : openSync(log, "w");
    const stdout = [];
    const stderr = [];
    let timer;
    let drain;
    let lost;
    const detached = timeout !== undefined || lock.getStore()?.held === true;
    const done = () => {
      clearTimeout(timer);
      clearTimeout(drain);
      if (fd !== undefined) closeSync(fd);
    };
    let child;
    try {
      child = spawn(cmd, args, {
        cwd,
        env: { ...childVariables },
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
        detached,
      });
    } catch (e) {
      done();
      fail(e);
      return;
    }
    const tree = {
      pid: child.pid,
      group: detached ? child.pid : undefined,
      seen: new Set(child.pid === undefined ? [] : [child.pid]),
    };
    if (child.pid !== undefined) trees.add(tree);
    const end = () => {
      killTree(tree);
      // What has left the tree may still hold the pipes.
      drain ??= setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, 200);
    };
    for (const [stream, chunks] of [
      [child.stdout, stdout],
      [child.stderr, stderr],
    ]) {
      stream?.on("data", (chunk) => {
        chunks.push(chunk);
        if (fd === undefined || lost !== undefined) return;
        try {
          // All of it: a single write may take only a part.
          writeFileSync(fd, chunk);
        } catch (e) {
          // The stream is still read, so nothing blocks on it.
          lost = e;
          end();
        }
      });
    }
    // A command may exit without reading its input.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
    if (timeout !== undefined) {
      timer = setTimeout(() => {
        tree.expired = true;
        end();
      }, timeout);
    }
    let failed = false;
    child.on("error", (e) => {
      failed = true;
      trees.delete(tree);
      done();
      fail(e);
    });
    child.on("close", async (code, signal) => {
      if (failed) return;
      // A throw in here would reach no caller, and `run` would never settle.
      try {
        done();
        await tree.ending;
        // A process that is about to die of a signal does nothing more.
        if (dying) return;
        trees.delete(tree);
        if (lost !== undefined)
          throw new Error(
            `cannot write ${show(log)}: ${escapeForLog(lost.message)}`,
          );
        resolve({
          // A command that ran out of time did not succeed, whatever it exited with.
          code: tree.expired ? null : code,
          signal: tree.expired ? "SIGKILL" : signal,
          stdout: Buffer.concat(stdout).toString(),
          stderr: Buffer.concat(stderr).toString(),
        });
      } catch (e) {
        trees.delete(tree);
        reject(e);
      }
    });
  });
}

/**
 * Has `shell` read `source` without running it; `code` is null when the shell can't be started. Apart from `run`, so that no
 * shell is ever the command of a call that takes its arguments from elsewhere.
 */
export function checkShell(shell, source) {
  const { status, stderr } = spawnSync(shell, ["-n"], {
    env: { ...childEnv() },
    input: source,
    encoding: "utf8",
    // An error quotes the line it is in.
    maxBuffer: 1 << 26,
  });
  return { code: status, stderr: stderr ?? "" };
}

/** An argument as it is written in an error message. */
const show = (arg) =>
  /^[\w@%+=:,./^~-]+$/.test(arg) ? arg : escapeForLog(arg);

async function checked(cmd, args, options) {
  const { code, signal, stdout, stderr } = await run(cmd, args, options);
  if (code === 0) return stdout.trim();
  const how = code === null ? `signal ${signal}` : `exit ${code}`;
  const why = stderr.trim();
  throw new Error(
    `${[cmd, ...args].map(show).join(" ")} failed (${how})${why === "" ? "" : `: ${escapeForLog(why)}`}`,
  );
}

/** The trimmed stdout of `git args`; throws an Error naming the command when it fails. */
export const git = (args, options) => checked("git", args, options);

/** The trimmed stdout of `gh args`; throws an Error naming the command when it fails. */
export const gh = (args, options) => checked("gh", args, options);

/** The result of `git args`, as `run` gives it. */
export const tryGit = (args, options) => run("git", args, options);

/** The command that runs another while holding the lock on a file, and exits 75 at once when the file is locked. */
const LOCKER =
  process.platform === "darwin" || process.platform === "freebsd"
    ? ["lockf", "-s", "-k", "-t", "0"]
    : ["flock", "-n", "-E", "75"];

/**
 * Locks `file` if it is free, and resolves the function that unlocks it, or null. The lock is the kernel's, held by a helper
 * process for as long as its stdin is open, so it is released when this process ends, however it ends.
 */
function tryLock(file) {
  const [cmd, ...options] = LOCKER;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...options, file, "sh", "-c", "echo; exec cat"], {
      env: { ...childEnv() },
      stdio: ["pipe", "pipe", "ignore"],
      // Out of reach of a Ctrl-C that the holder handles.
      detached: true,
    });
    const closed = new Promise((done) => child.on("close", done));
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.stdout.once("data", () =>
      resolve(async () => {
        child.stdin.end();
        await closed;
      }),
    );
    void closed.then((code) => {
      if (code === 75) resolve(null);
      else reject(new Error(`cannot lock ${show(file)}: ${cmd} exit ${code}`));
    });
  });
}

/** The directory of the lock files, which only this user can write. */
function lockDirectory() {
  const uid = process.getuid();
  const dir = join(tmpdir(), `wf-lock-${uid}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
    throw new Error(`${show(dir)} is not a directory private to this user`);
  return dir;
}

/** Who holds the slot `file`, or undefined when its holder is gone. */
function holder(file) {
  try {
    const { pid, cwd } = JSON.parse(readFileSync(`${file}.holder`, "utf8"));
    process.kill(pid, 0);
    return `pid ${pid} in ${escapeForLog(cwd)}`;
  } catch {
    return undefined;
  }
}

/**
 * Runs `fn` holding `need` of the machine's `slots` test slots, and returns its value. A caller takes its slots while it holds
 * the turn lock, so only one caller at a time waits for slots, and two that need both can't each hold one. Calls can't
 * nest, here or in a child process: the inner one would wait for the outer.
 */
export async function withTestLock(fn, { slots = 2, need = 1 } = {}) {
  if (need < 1 || need > slots)
    throw new Error(`cannot hold ${need} of ${slots} test slots`);
  if (lock.getStore()?.held)
    throw new Error(
      "withTestLock calls can't nest: the caller holds the test lock",
    );
  const dir = lockDirectory();
  if (process.env.WF_TEST_LOCK === dir)
    throw new Error("the process that started this one holds the test lock");
  const files = Array.from({ length: slots }, (_, i) => join(dir, `slot${i}`));
  let announced = false;
  const waitFor = async (attempt) => {
    for (;;) {
      const release = await attempt();
      if (release !== null) return release;
      const holders = files
        .filter((file) => !held.has(file))
        .map(holder)
        .filter((h) => h !== undefined);
      if (!announced && holders.length > 0) {
        announced = true;
        process.stderr.write(
          `waiting for the test lock, held by ${holders.join(" and ")}\n`,
        );
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  const held = new Map();
  const takeSlot = async () => {
    for (const file of files) {
      if (held.has(file)) continue;
      const release = await tryLock(file);
      if (release === null) continue;
      held.set(file, release);
      writeFileSync(
        `${file}.holder`,
        JSON.stringify({ pid: process.pid, cwd: process.cwd() }),
      );
      return release;
    }
    return null;
  };
  try {
    const endTurn = await waitFor(() => tryLock(join(dir, "turn")));
    try {
      while (held.size < need) await waitFor(takeSlot);
    } finally {
      await endTurn();
    }
    const holding = { dir, held: true };
    try {
      return await lock.run(holding, fn);
    } finally {
      holding.held = false;
    }
  } finally {
    for (const [file, release] of held) {
      try {
        rmSync(`${file}.holder`, { force: true });
      } catch {
        // Not a file of ours; the slot is still given up.
      }
      await release();
    }
  }
}

const scratch = new Set();

function removeScratch() {
  for (const dir of scratch) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // It stays behind; the others still go, and the process still ends.
    }
  }
  scratch.clear();
}

/**
 * A new temporary directory, `{ path, keep }`, removed on exit, and on a signal that ends the process, unless `keep()` is
 * called.
 */
export function scratchDir(prefix) {
  watch();
  const path = mkdtempSync(join(tmpdir(), prefix));
  scratch.add(path);
  return { path, keep: () => void scratch.delete(path) };
}

/** The characters that mean something else than themselves in a glob. */
const GLOB = new Set("\\*?[]{}()|!+@");
/** `path` as a glob that matches it alone. */
const literally = (path) =>
  Array.from(path, (c) => (GLOB.has(c) ? `\\${c}` : c)).join("");

/**
 * Narrows what Vitest would run for filters, which match any path that holds them, to the paths in `named`, files or
 * directories. `listed` is the JSON of `vitest list --filesOnly`. Returns the files that run, the named paths that have none, and the
 * arguments that leave out the other files.
 */
export function onlyNamed(listed, named) {
  const files = [...new Set(JSON.parse(listed).map((entry) => entry.file))];
  const under = (file, path) => {
    const real = realpathSync(file);
    const of = realpathSync(path);
    return real === of || real.startsWith(`${of}${sep}`);
  };
  const wanted = files.filter((file) => named.some((p) => under(file, p)));
  return {
    wanted,
    missing: named.filter((p) => !wanted.some((file) => under(file, p))),
    exclude: files
      .filter((file) => !wanted.includes(file))
      .flatMap((file) => ["--exclude", literally(file)]),
  };
}

/**
 * The failing lines (test names, errors and their places, and a run that found no tests) and the counts of a Vitest run's
 * output, without ANSI codes.
 */
export function failures(text) {
  const all = stripVTControlCharacters(text).split("\n");
  return {
    // The line under a `FAIL` line is its error, whatever the error is named.
    lines: all.filter(
      (line, i) =>
        /^ FAIL |^(?:Unknown )?\w*Error\b[^:]*:|^ ❯ .*:\d+:\d+$|^No test files found(?!.*code 0)/.test(
          line,
        ) ||
        (all[i - 1]?.startsWith(" FAIL ") && !/^(?:⎯|$)/.test(line)),
    ),
    counts: all
      .filter((line) => /^\s*(?:Test Files|Tests|Errors) {2}/.test(line))
      .map((line) => line.trim()),
  };
}
