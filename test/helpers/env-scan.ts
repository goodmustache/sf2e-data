// A static scan for tests whose child processes inherit the environment of the test run (RELEASE-010).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { escapeRegExp } from "../../scripts/cli.mjs";
import { code, sourceFiles } from "./regexp-scan.ts";
import {
  callArgs,
  splitTop,
  type Arg,
  type Lexed,
} from "../../guard-git/source.mjs";
import { initializerStart } from "../../guard-git/scope.mjs";
import { root } from "./workflow.ts";

const CALL_NAMES = "spawnSync|execFileSync|execFile|spawn|execSync|exec|fork";
/** Names a method of another object can share (`RE.exec(`, `cluster.fork(`): a method call counts only on a child_process namespace. */
const AMBIGUOUS = new Set(["exec", "fork"]);
const NAMESPACES = ["child_process", "childProcess", "cp"];
const CHILD_PROCESS = /["'`](?:node:)?child_process["'`]/;
const PROCESS_MODULE = /["'`](?:node:)?process["'`]\s*$/;

/** Members every object has: `process.env.valueOf()` would hand out the whole environment. */
const OBJECT_MEMBERS = new Set(Object.getOwnPropertyNames(Object.prototype));

let envParameters: Map<string, number> | undefined;
/** Exported functions of `scripts/*.mjs` that take an `env` parameter, with its position, from the declarations in `scripts/*.d.mts`. */
function envFunctions(): Map<string, number> {
  if (envParameters !== undefined) return envParameters;
  envParameters = new Map();
  const dir = join(root, "scripts");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".d.mts"))) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(/export function (\w+)\(([^)]*)\)/g)) {
      const parameters = m[2]!;
      const index = splitTop(parameters).findIndex(([a, b]) =>
        /^env\??\s*:/.test(parameters.slice(a, b).trim()),
      );
      if (index !== -1) envParameters.set(m[1]!, index);
    }
  }
  return envParameters;
}

/**
 * The text just before `end`: the patterns that read back from a position need only the last few tokens, and reading the
 * whole prefix for each match makes the scan quadratic in the file. A comment of more than 256 characters between two of
 * those tokens hides the first: after one, a key `spawnSync:` in an object is reported as a hidden call, and in
 * `cp /* … *\/ .fork("a")` the call is not checked.
 */
export const tail = (text: string, end: number): string =>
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

function findParameter(masked: string, name: string): boolean {
  if (new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*=>`).test(masked))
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
          new RegExp(`^${escapeRegExp(name)}\\s*(?:[?:=]|$)`).test(p) ||
          new RegExp(`^\\{[^}]*\\b${escapeRegExp(name)}\\b`).test(p),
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
      new RegExp(
        `(?<![\\w$.])${escapeRegExp(name)}\\s*\\??\\s*:\\s*(\\{[^}]*\\}|[A-Za-z_$][\\w$]*)`,
        "g",
      ),
    ),
  ].map((m) => m[1]!);
  if (types.length === 0) return false;
  return types.every((type) => {
    let body = type.startsWith("{") ? type : undefined;
    if (body === undefined) {
      body =
        new RegExp(
          `\\binterface\\s+${escapeRegExp(type)}\\b[^{]*(\\{[^}]*\\})`,
        ).exec(masked)?.[1] ??
        new RegExp(
          `\\btype\\s+${escapeRegExp(type)}\\s*=\\s*(\\{[^}]*\\})`,
        ).exec(masked)?.[1];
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
    new RegExp(
      `\\b(?:const|let|var)\\s*\\{[^}]*\\b${escapeRegExp(name)}\\b`,
    ).test(lexed.masked)
  )
    return `a \`${name}\` in a file where \`${name}\` is also destructured from an object`;
  const bindings = [
    ...lexed.masked.matchAll(
      new RegExp(`\\b(const|let|var)\\s+${escapeRegExp(name)}\\b`, "g"),
    ),
  ].flatMap((m) => {
    const start = initializerStart(lexed.masked, m.index + m[0].length);
    return start === undefined
      ? []
      : [
          {
            index: m.index,
            keyword: m[1]!,
            initializer: lexed.masked.slice(start, start + 12),
          },
        ];
  });
  const last = bindings.filter((b) => b.index < at).pop();
  if (
    last === undefined ||
    !SCRATCH.test(last.initializer) ||
    last.keyword !== "const"
  )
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

const BUN_EXECUTABLES = ["process.execPath", "BUN"];
/** The names that stand for the Bun executable: `process.execPath`, `BUN`, and each local name bound to one of them (`const bun = BUN`). */
function bunNames(masked: string): string[] {
  const aliases = masked.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]*)?=\s*(?:process\s*\.\s*execPath|BUN)(?![\w$])(?!\s*(?:\?\.|\.|\[|\())/g,
  );
  return [...BUN_EXECUTABLES, ...Array.from(aliases, (m) => m[1]!)];
}
/** Why a call that starts Bun (one of `names` as its program) doesn't pass `--no-env-file` first, or undefined. */
function bunWithoutFlag(args: Arg[], names: string[]): string | undefined {
  const bun = args[0]?.text;
  if (bun === undefined || !names.includes(bun)) return undefined;
  return /^\[\s*(?:"--no-env-file"|'--no-env-file'|`--no-env-file`)\s*[,\]]/.test(
    args[1]?.text ?? "",
  )
    ? undefined
    : `${bun} started without --no-env-file`;
}

/** Every child-process call without an `env` option and every use of the whole environment in `source`. */
export function violations(source: string): string[] {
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
  const bun = bunNames(lexed.masked);
  for (const m of text.matchAll(
    new RegExp(`(?<![\\w$])(${CALL_NAMES})(?![\\w$])`, "g"),
  )) {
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
    const bunProblem = bunWithoutFlag(args, bun);
    if (bunProblem !== undefined) out.push(bunProblem);
  }
  // The extract spawn wrapper builds its own environment, so only the Bun flag is checked on its calls.
  for (const m of text.matchAll(/(?<![\w$.])run\s*\(/g)) {
    if (/\bfunction\s+$/.test(tail(text, m.index))) continue;
    const bunProblem = bunWithoutFlag(
      callArgs(lexed, m.index + m[0].length - 1),
      bun,
    );
    if (bunProblem !== undefined) out.push(bunProblem);
  }
  for (const m of lexed.stripped.matchAll(
    /`#!\$\{\s*([\w$.]+)\s*\}(?! --no-env-file)/g,
  )) {
    if (lexed.masked[m.index] === "`" && bun.includes(m[1]!))
      out.push(`${m[1]!} shebang without --no-env-file`);
  }
  for (const space of namespaces) {
    const bare = text.matchAll(
      new RegExp(
        `(?<![\\w$.])${escapeRegExp(space)}(?![\\w$])(?!\\s*(?:\\?\\.|\\.)\\s*[A-Za-z_$])`,
        "g",
      ),
    );
    out.push(
      ...Array.from(
        bare,
        () =>
          `child_process namespace \`${space}\` used other than through a member`,
      ),
    );
  }
  for (const [name, index] of envFunctions()) {
    for (const m of text.matchAll(
      new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*\\(`, "g"),
    )) {
      if (/\bfunction\s+$/.test(tail(text, m.index))) continue;
      const args = callArgs(lexed, m.index + m[0].length - 1);
      if (args.length <= index && !args.some((a) => a.masked.startsWith("...")))
        out.push(`${name}(…) without its env argument`);
      else if (args[index]?.text === "undefined")
        out.push(`${name}(…) with env \`undefined\``);
    }
  }
  return out;
}

/** The violations of each test file, as `file: violation` lines. */
export function scan(
  dirs: string[],
  extensions: string[],
  base: string = root,
): string[] {
  return sourceFiles(dirs, extensions, base).flatMap((f) =>
    violations(readFileSync(join(base, f), "utf8")).map((v) => `${f}: ${v}`),
  );
}
