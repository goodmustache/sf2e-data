// SPDX-License-Identifier: Apache-2.0
// A static scan for tests whose child processes inherit the environment of the test run (GUARD-010).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { code, sourceFiles } from "./regexp-scan.ts";
import { callArgs, splitTop, type Arg, type Lexed } from "../../source.mjs";
import { isTest, root } from "./repo.ts";

const CALL_NAME =
  /(?<![\w$])(spawnSync|execFileSync|execFile|spawn|execSync|exec|fork)(?![\w$])/g;
/** Names a method of another object can share (`RE.exec(`, `cluster.fork(`): a method call counts only on a child_process namespace. */
const AMBIGUOUS = new Set(["exec", "fork"]);
const NAMESPACES = ["child_process", "childProcess", "cp"];
const CHILD_PROCESS = /["'`](?:node:)?child_process["'`]/;
const PROCESS_MODULE = /["'`](?:node:)?process["'`]\s*$/;

/** Members every object has: `process.env.valueOf()` would hand out the whole environment. */
const OBJECT_MEMBERS = new Set(Object.getOwnPropertyNames(Object.prototype));

/** The text just before `end`: the patterns that read back from a position need only the last few tokens, and reading the whole prefix for each match makes the scan quadratic in the file. */
const tail = (text: string, end: number): string =>
  text.slice(Math.max(0, end - 256), end);

/** The members read after the `process` that ends at `end`, as far as the first two: a name, or null for a computed one. */
function members(stripped: string, end: number): Array<string | null> {
  const chain: Array<string | null> = [];
  for (let rest = stripped.slice(end); chain.length < 2;) {
    const m =
      /^\s*(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)/.exec(rest) ??
      /^\s*(?:\?\.\s*)?\[\s*(?:"([^"]*)"|'([^']*)'|`([^`$]*)`)\s*\]/.exec(rest);
    if (m) {
      chain.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? null);
      rest = rest.slice(m[0].length);
    } else if (/^\s*(?:\?\.\s*)?\[/.test(rest)) {
      chain.push(null);
      break;
    } else break;
  }
  return chain;
}

/** The ways the text reaches the whole environment of the test run. */
function wholeEnvironment({ masked, stripped }: Lexed): string[] {
  const out: string[] = [];
  const show = (index: number, length: number): string =>
    stripped.slice(index, index + length).replace(/\s+/g, " ");
  for (const m of masked.matchAll(
    /(?<![\w$]|(?<!\.)\.)(?:globalThis\s*\.\s*)?process(?![\w$])/g,
  )) {
    const chain = members(stripped, m.index + m[0].length);
    if (chain.length === 0 && /\btypeof\s+$/.test(tail(masked, m.index)))
      continue;
    if (chain.length === 0)
      out.push(
        `\`process\` used as a value, so the whole environment can be reached: \`${show(m.index, m[0].length)}\``,
      );
    else if (chain[0] === null) out.push("a computed member of `process`");
    else if (
      chain[0] === "env" &&
      (chain.length === 1 ||
        (typeof chain[1] === "string" && OBJECT_MEMBERS.has(chain[1])))
    ) {
      out.push(
        `the whole environment of the test run: \`process.env${chain[1] === undefined ? "" : `.${chain[1]}`}\``,
      );
    }
  }
  for (const m of masked.matchAll(
    /\bimport\b[^;"'`]*?\bfrom\s*(["'`])\s*\1/g,
  )) {
    if (PROCESS_MODULE.test(stripped.slice(m.index, m.index + m[0].length)))
      out.push(`an import of process: \`${show(m.index, m[0].length)}\``);
  }
  return out;
}

/** The local names of `child_process` namespace imports, the ranges of its import statements, and its renamed imports. */
function childProcessImports({ masked, stripped }: Lexed): {
  namespaces: string[];
  ranges: Array<[number, number]>;
  renamed: string[];
} {
  const namespaces = [...NAMESPACES];
  const ranges: Array<[number, number]> = [];
  const renamed: string[] = [];
  for (const m of masked.matchAll(
    /\bimport\b[^;"'`]*?\bfrom\s*(["'`])\s*\1/g,
  )) {
    const text = stripped.slice(m.index, m.index + m[0].length);
    if (!CHILD_PROCESS.test(text)) continue;
    ranges.push([m.index, m.index + m[0].length]);
    const namespace =
      /\*\s*as\s+([\w$]+)/.exec(text) ??
      /^\s*import\s+([\w$]+)\s*(?:,|from)/.exec(text);
    if (namespace) namespaces.push(namespace[1]!);
    if (/\{[^}]*\bas\b[^}]*\}/.test(text))
      renamed.push(text.replace(/\s+/g, " "));
  }
  return { namespaces, ranges, renamed };
}

/** The text with the given ranges blanked. */
function without(text: string, ranges: Array<[number, number]>): string {
  let out = text;
  for (const [a, b] of ranges)
    out =
      out.slice(0, a) + out.slice(a, b).replace(/[^\n]/g, " ") + out.slice(b);
  return out;
}

const NOT_FUNCTIONS = new Set([
  "if",
  "while",
  "for",
  "switch",
  "catch",
  "with",
]);

const parameterCache = new Map<string, Map<string, boolean>>();

/** True if the text declares a function (a `function`, an arrow function or a method) with a parameter named `name`, plain or destructured. */
function hasParameter(masked: string, name: string): boolean {
  let byName = parameterCache.get(masked);
  if (byName === undefined) parameterCache.set(masked, (byName = new Map()));
  let found = byName.get(name);
  if (found === undefined)
    byName.set(name, (found = findParameter(masked, name)));
  return found;
}

/** The identifiers in `text`. */
const namesIn = (text: string | undefined): string[] =>
  [...(text ?? "").matchAll(/[\w$]+/g)].map((m) => m[0]);

function findParameter(masked: string, name: string): boolean {
  if (
    [...masked.matchAll(/(?<![\w$.])([\w$]+)\s*=>/g)].some((m) => m[1] === name)
  )
    return true;
  for (
    let open = masked.indexOf("(");
    open !== -1;
    open = masked.indexOf("(", open + 1)
  ) {
    let depth = 0;
    let close = open;
    for (; close < masked.length; close++) {
      if ("([{".includes(masked[close]!)) depth++;
      else if (")]}".includes(masked[close]!) && --depth === 0) break;
    }
    const before = /([\w$]*)\s*$/.exec(tail(masked, open))![1]!;
    const after = masked.slice(close + 1);
    const declaration =
      /\bfunction\s*\*?\s*[\w$]*\s*$/.test(tail(masked, open)) ||
      /^\s*(?::[^;{=]*)?=>/.test(after) ||
      (!NOT_FUNCTIONS.has(before) &&
        before !== "" &&
        /^\s*(?::[^;{=]*)?\{/.test(after) &&
        !/(?:\.|\bnew\s+)\s*$/.test(tail(masked, open - before.length)));
    if (!declaration) continue;
    const parameters = splitTop(masked.slice(open + 1, close)).map(([a, b]) =>
      masked.slice(open + 1 + a, open + 1 + b).trim(),
    );
    if (
      parameters.some(
        (p) =>
          /^([\w$]+)\s*(?:[?:=]|$)/.exec(p)?.[1] === name ||
          namesIn(/^\{([^}]*)/.exec(p)?.[1]).includes(name),
      )
    )
      return true;
  }
  return false;
}

const SCRATCH = /^(?:testEnv\s*\(|\{)/;
const MEMBER_ENV = /^([A-Za-z_$][\w$]*)\.env$/;

/** True if every declared type of the parameter `name` has a required `env` property. */
function hasRequiredEnv(masked: string, name: string): boolean {
  const types = [
    ...masked.matchAll(
      /(?<![\w$.])([\w$]+)\s*\??\s*:\s*(\{[^}]*\}|[A-Za-z_$][\w$]*)/g,
    ),
  ]
    .filter((m) => m[1] === name)
    .map((m) => m[2]!);
  if (types.length === 0) return false;
  return types.every((type) => {
    let body = type.startsWith("{") ? type : undefined;
    if (body === undefined) {
      body =
        [...masked.matchAll(/\binterface\s+([\w$]+)\b[^{]*(\{[^}]*\})/g)].find(
          (m) => m[1] === type,
        )?.[2] ??
        [...masked.matchAll(/\btype\s+([\w$]+)\s*=\s*(\{[^}]*\})/g)].find(
          (m) => m[1] === type,
        )?.[2];
    }
    return (
      body !== undefined &&
      /[{;,\s]env\s*:/.test(body) &&
      !/[{;,\s]env\s*\?/.test(body)
    );
  });
}

/** Why `name` (an identifier used as an env value, before `at`) is not built from scratch, or undefined if it is. */
function bindingProblem(
  lexed: Lexed,
  name: string,
  at: number,
): string | undefined {
  // The binding is found by name for the whole file, so a parameter of that name anywhere in it makes the name ambiguous.
  if (hasParameter(lexed.masked, name))
    return `a \`${name}\` in a file where \`${name}\` is also a parameter name`;
  if (
    [...lexed.masked.matchAll(/\b(?:const|let|var)\s*\{([^}]*)/g)].some((m) =>
      namesIn(m[1]).includes(name),
    )
  )
    return `a \`${name}\` in a file where \`${name}\` is also destructured from an object`;
  const bindings = [
    ...lexed.masked.matchAll(
      /\b(const|let|var)\s+([\w$]+)\b\s*(?::[^=;]+)?=\s*(?=([\s\S]{0,12}))/g,
    ),
  ].filter((m) => m[2] === name);
  const last = bindings.filter((b) => b.index < at).pop();
  if (last === undefined || !SCRATCH.test(last[3]!) || last[1] !== "const")
    return `a \`${name}\` whose nearest preceding binding is not a const bound to testEnv(...) or an object literal`;
  return undefined;
}

/** Why the arguments of a child-process call don't pass an environment built from scratch, or undefined if they do. */
function envProblem(lexed: Lexed, args: Arg[]): string | undefined {
  const options = [...args]
    .reverse()
    .find((a) => a.masked.startsWith("{") && a.masked.endsWith("}"));
  if (options === undefined) return "without an env option";
  const inner = options.masked.slice(1, -1);
  let found = false;
  for (const [a, b] of splitTop(inner)) {
    const keyed = /^(?:env|["']env["'])\s*:\s*([\s\S]*)$/.exec(
      lexed.stripped.slice(options.start + 1 + a, options.start + 1 + b).trim(),
    );
    if (keyed) {
      const value = keyed[1]!.trim();
      if (/^(?:undefined|void\s+0)$/.test(value))
        return "with `env: undefined`, which inherits the environment";
      const member = MEMBER_ENV.exec(value);
      let why: string | undefined;
      if (SCRATCH.test(value)) why = undefined;
      else if (member !== null)
        why = hasRequiredEnv(lexed.masked, member[1]!)
          ? undefined
          : `with \`env: ${value}\`, which is not a parameter with a required \`env\``;
      else if (/^[A-Za-z_$][\w$]*$/.test(value)) {
        const problem = bindingProblem(lexed, value, options.start);
        why =
          problem === undefined
            ? undefined
            : `with \`env: ${value}\`, ${problem}`;
      } else
        why = `with \`env: ${value}\`, which is not built from testEnv(...), an object literal or a const bound to one`;
      if (why !== undefined) return why;
      found = true;
    } else if (inner.slice(a, b).trim() === "env") {
      const why = bindingProblem(lexed, "env", options.start);
      if (why !== undefined) return `with a shorthand ${why}`;
      found = true;
    }
  }
  return found ? undefined : "without an env option";
}

/** Every child-process call without an `env` option and every use of the whole environment in `source`. `scriptFunctions` maps functions that take an `env` to its position; by default there are none. */
export function violations(
  source: string,
  scriptFunctions: Map<string, number> = new Map(),
): string[] {
  const lexed = code(source);
  const out = wholeEnvironment(lexed);
  const { namespaces, ranges, renamed } = childProcessImports(lexed);
  for (const text of renamed)
    out.push(
      `a renamed child-process import hides its calls from the scan: \`${text}\``,
    );
  for (const m of lexed.masked.matchAll(
    /\b(?:import|require)\s*\(\s*(["'`])\s*\1\s*\)?/g,
  )) {
    if (
      CHILD_PROCESS.test(lexed.stripped.slice(m.index, m.index + m[0].length))
    )
      out.push(
        "child_process loaded dynamically, so the scan can't see its calls",
      );
  }
  const text = without(lexed.masked, ranges);
  for (const m of text.matchAll(CALL_NAME)) {
    const name = m[1]!;
    const before = tail(text, m.index);
    if (/\bfunction\s+$/.test(before)) continue;
    const receiver = /([\w$]*)\s*(?:\?\.|\.)\s*$/.exec(before);
    if (
      receiver !== null &&
      AMBIGUOUS.has(name) &&
      !namespaces.includes(receiver[1]!)
    )
      continue;
    const open = /^\s*\(/.exec(text.slice(m.index + m[0].length));
    if (open === null) {
      if (
        /\btypeof\s+$/.test(before) ||
        (/^\s*:/.test(text.slice(m.index + m[0].length)) &&
          /[{,]\s*$/.test(before))
      )
        continue;
      out.push(
        `\`${name}\` used other than as a direct call, which hides it from the scan`,
      );
      continue;
    }
    const args = callArgs(lexed, m.index + m[0].length + open[0].length - 1);
    const why = envProblem(lexed, args);
    if (why !== undefined) out.push(`${name}(…) ${why}`);
    if (
      args[0]?.text === "process.execPath" &&
      !/^\[\s*(?:"--no-env-file"|'--no-env-file'|`--no-env-file`)\s*[,\]]/.test(
        args[1]?.text ?? "",
      )
    ) {
      out.push("process.execPath started without --no-env-file");
    }
  }
  for (const m of lexed.stripped.matchAll(
    /`#!\$\{process\.execPath\}(?! --no-env-file)/g,
  )) {
    if (lexed.masked[m.index] === "`")
      out.push("process.execPath shebang without --no-env-file");
  }
  for (const m of text.matchAll(
    /(?<![\w$.])([\w$]+)(?![\w$])(?!\s*(?:\?\.|\.)\s*[A-Za-z_$])/g,
  )) {
    if (namespaces.includes(m[1]!))
      out.push(
        `child_process namespace \`${m[1]}\` used other than through a member`,
      );
  }
  for (const m of text.matchAll(/(?<![\w$.])([\w$]+)\s*\(/g)) {
    const index = scriptFunctions.get(m[1]!);
    if (index === undefined || /\bfunction\s+$/.test(tail(text, m.index)))
      continue;
    const name = m[1]!;
    const args = callArgs(lexed, m.index + m[0].length - 1);
    if (args.length <= index && !args.some((a) => a.masked.startsWith("...")))
      out.push(`${name}(…) without its env argument`);
    else if (args[index]?.text === "undefined")
      out.push(`${name}(…) with env \`undefined\``);
  }
  return out;
}

/** The violations of each test file, as `file: violation` lines. */
export function scan(
  dirs: string[],
  extensions: string[],
  base: string = root,
): string[] {
  return scanFiles(sourceFiles(dirs, extensions, base), base);
}

/** The violations of each of `files` (relative to `base`), as `file: violation` lines. */
export function scanFiles(files: string[], base: string = root): string[] {
  return files.flatMap((f) =>
    violations(readFileSync(join(base, f), "utf8")).map((v) => `${f}: ${v}`),
  );
}

/** One read of a variable of the environment: its name (null when computed) and the code that follows it, on one line. */
export interface EnvRead {
  name: string | null;
  after: string;
}

/** Every `process.env.<NAME>` (or `process.env["NAME"]`) read in `source`, with the code right after it. */
export function envReads(source: string): EnvRead[] {
  const lexed = code(source);
  const out: EnvRead[] = [];
  for (const m of lexed.masked.matchAll(
    /(?<![\w$]|(?<!\.)\.)(?:globalThis\s*\.\s*)?process(?![\w$])/g,
  )) {
    const end = m.index + m[0].length;
    const chain = members(lexed.stripped, end);
    if (chain[0] !== "env" || chain.length < 2) continue;
    const rest = lexed.stripped
      .slice(end)
      .replace(/^\s*(?:\?\.\s*|\.\s*)env/, "");
    const member =
      /^\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*|^\s*(?:\?\.\s*)?\[[^\]]*\]/.exec(
        rest,
      );
    const after = member === null ? rest : rest.slice(member[0].length);
    out.push({
      name: chain[1] ?? null,
      after: after.split("\n", 1)[0]!.trim(),
    });
  }
  return out;
}

/** The test files that are checked like code outside tests: the host fixtures, which run outside the test process. */
export const FIXTURE_FILES = /^test\/fixtures\//;

/** True if the environment reads of `file` are checked against the allowlist: code outside tests, and the fixtures. */
export const readChecked = (file: string): boolean =>
  !isTest(file) || FIXTURE_FILES.test(file);

/** The variables `wf/run.mjs` passes on to child processes, and, as `null`, its reads of the numbered git configuration pairs. */
const CHILD_ENV = [
  "CI",
  "GH_CONFIG_DIR",
  "GH_HOST",
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_SYSTEM",
  "GNUPGHOME",
  "GPG_TTY",
  "HOME",
  "LANG",
  "LC_ALL",
  "LC_COLLATE",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
  "NO_COLOR",
  "PATH",
  "SSH_AGENT_PID",
  "SSH_AUTH_SOCK",
  "TERM",
  "TMPDIR",
  "USER",
  "WF_TEST_LOCK",
  "XDG_CONFIG_HOME",
  null,
];

/** The variables code outside tests may read, by file; the first area that matches a file applies (GUARD-010). */
export const ALLOWED_ENV: ReadonlyArray<
  readonly [RegExp, ReadonlyArray<string | null>]
> = [
  [/^guard-git\.mjs$/, ["CLAUDE_PROJECT_DIR", "HOME", "PATH"]],
  [
    /^test\/fixtures\/host\/repo-guard\.mjs$/,
    ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "HOME", "PATH"],
  ],
  [/^wf\/run\.mjs$/, CHILD_ENV],
];

/** Why the environment reads of `source` (code outside tests, in `file`) break GUARD-010: a name outside the file's allowlist. */
export function envReadViolations(source: string, file: string): string[] {
  const allowed = ALLOWED_ENV.find(([area]) => area.test(file))?.[1] ?? [];
  const out: string[] = [];
  for (const { name } of envReads(source)) {
    if (!allowed.includes(name))
      out.push(
        `reads ${name === null ? "a computed variable" : `\`${name}\``}, which is not allowed in ${file}`,
      );
  }
  return out;
}
