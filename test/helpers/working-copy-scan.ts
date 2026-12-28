// SPDX-License-Identifier: Apache-2.0
// A static scan for tests that read the repository's working-tree package.json or bun.lock (RELEASE-013). An install that
// overrides the schema rewrites both before CI's test step, so tests read them as committed at HEAD (helpers/lock.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { escapeRegExp } from "../../scripts/cli.mjs";
import { tail } from "./env-scan.ts";
import { code, sourceFiles } from "./regexp-scan.ts";
import {
  callArgs,
  splitTop,
  type Arg,
  type Lexed,
} from "../../guard-git/source.mjs";
import { root } from "./workflow.ts";
import {
  closing,
  expressionEnd,
  functionHead,
  initializerStart,
  resolve,
} from "../../guard-git/scope.mjs";

const TARGET = /^(?:\.\/)?(?:package\.json|bun\.lock)$/;
const ANY_CALL = /(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g;
const CHILD_PROCESS_CALL =
  /(?<![\w$])(spawnSync|execFileSync|execFile|spawn|execSync|exec|fork)\s*\(/g;
/** Calls of fs functions that read or copy the path in their first argument. */
const FS_READ_CALL =
  /(?<![\w$])(readFileSync|readFile|existsSync|statSync|lstatSync|openSync|createReadStream|copyFileSync|copyFile|cpSync|cp|accessSync|access)\s*\(/g;
const READ_PIN_CALL = /(?<![\w$])(readPin)\s*\(/g;
const COPIES = new Set(["cpSync", "cp"]);

let pinScripts: string[] | undefined;
/** The scripts that read package.json or bun.lock from their working directory: those whose source names one or calls `readPin`. */
function scriptsReadingPin(): string[] {
  if (pinScripts !== undefined) return pinScripts;
  const dir = join(root, "scripts");
  pinScripts = readdirSync(dir)
    .filter((f) => f.endsWith(".mjs"))
    .filter((f) =>
      /["'`](?:\.\/)?(?:package\.json|bun\.lock)["'`]|\breadPin\s*\(/.test(
        readFileSync(join(dir, f), "utf8"),
      ),
    );
  return pinScripts;
}

/** The value of a string literal argument, or undefined. */
function literal(text: string): string | undefined {
  const m = /^\s*(?:"([^"\\]*)"|'([^'\\]*)'|`([^`\\$]*)`)\s*$/.exec(text);
  return m === null ? undefined : (m[1] ?? m[2] ?? m[3]);
}

/** The `..` segments of each string literal in `text`, or undefined when a literal holds anything else. */
function dots(text: string): number | undefined {
  let count = 0;
  for (const m of text.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)) {
    const segments = (m[1] ?? m[2] ?? m[3]!)
      .split("/")
      .filter((s) => s !== "" && s !== ".");
    if (segments.some((s) => s !== "..")) return undefined;
    count += segments.length;
  }
  return count;
}

/** Whether `text` names the repository root: a root binding, `process.cwd()`, or the file's directory climbed `depth` levels. */
function isRoot(text: string, roots: Set<string>, depth: number): boolean {
  const t = text.trim();
  if (roots.has(t) || /^process\s*\.\s*cwd\s*\(\s*\)$/.test(t)) return true;
  return (
    /\bimport\s*\.\s*meta\s*\.\s*(?:dirname|url)\b/.test(t) && dots(t) === depth
  );
}

/** Each `const`/`let`/`var` binding of a plain name, with its initializer. */
function bindings({ masked, stripped }: Lexed): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const m of masked.matchAll(
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
  )) {
    const start = initializerStart(masked, m.index + m[0].length);
    if (start !== undefined)
      out.push([
        m[1]!,
        stripped.slice(start, expressionEnd(masked, start)).trim(),
      ]);
  }
  return out;
}

/** The names bound to the repository root: `root` imported from helpers/workflow.ts, and bindings to a root expression. */
function rootNames(lexed: Lexed, depth: number): Set<string> {
  const roots = new Set<string>();
  for (const m of lexed.masked.matchAll(
    /\bimport\s*\{([^}]*)\}\s*from\s*(["'`])\s*\2/g,
  )) {
    const from = lexed.stripped.slice(m.index, m.index + m[0].length);
    if (
      !/["'`](?:\.\/|\.\.\/)*(?:helpers\/)?workflow(?:\.[jt]s)?["'`]\s*$/.test(
        from,
      )
    )
      continue;
    for (const part of m[1]!.split(",")) {
      const named = /^\s*root(?:\s+as\s+([\w$]+))?\s*$/.exec(part);
      if (named) roots.add(named[1] ?? "root");
    }
  }
  const all = bindings(lexed);
  for (let size = -1; size !== roots.size;) {
    size = roots.size;
    for (const [name, init] of all)
      if (isRoot(init, roots, depth)) roots.add(name);
  }
  return roots;
}

/** Whether the arguments join a root and a path to package.json or bun.lock: `join(root, "package.json")`, `new URL("../bun.lock", import.meta.url)`, or `join(root, dir, "package.json")`, whose `dir` can be `"."`. */
function rootedTarget(
  args: Arg[],
  roots: Set<string>,
  depth: number,
  fixed: (arg: Arg) => boolean,
): boolean {
  const at = args.findIndex((a) =>
    TARGET.test(literal(a.text)?.split("/").at(-1) ?? ""),
  );
  if (at === -1) return false;
  const climbs = literal(args[at]!.text)!
    .split("/")
    .filter((s) => s !== "" && s !== ".")
    .slice(0, -1);
  if (climbs.some((s) => s !== "..")) return false;
  const base = args.filter((_a, i) => i !== at);
  const literals = base.filter((a) => literal(a.text) !== undefined);
  // A segment bound to literal directory names leads below the root, as a literal one does.
  if (base.some((a, i) => i > 0 && fixed(a))) return false;
  const others = base.filter((a) => literal(a.text) === undefined);
  const climbed = literals.reduce(
    (n, a) => n + (dots(a.text) ?? Number.NaN),
    climbs.length,
  );
  if (others.length > 1) {
    const first = others[0]!.text.trim();
    return (
      climbed === 0 &&
      (roots.has(first) || /^process\s*\.\s*cwd\s*\(\s*\)$/.test(first))
    );
  }
  if (others.length !== 1) return false;
  if (
    roots.has(others[0]!.text.trim()) ||
    /^process\s*\.\s*cwd\s*\(\s*\)$/.test(others[0]!.text.trim())
  )
    return climbed === 0;
  return (
    /\bimport\s*\.\s*meta\s*\.\s*(?:dirname|url)\b/.test(others[0]!.text) &&
    climbed + (dots(others[0]!.text) ?? Number.NaN) === depth
  );
}

/** Each call in `lexed` that `pattern` (global, the name in group 1, ending at the open parenthesis) matches, with its arguments. */
function calls(
  lexed: Lexed,
  pattern: RegExp,
): Array<{ name: string; index: number; args: Arg[] }> {
  const out: Array<{ name: string; index: number; args: Arg[] }> = [];
  for (const m of lexed.masked.matchAll(pattern)) {
    if (/\bfunction\s+$/.test(tail(lexed.masked, m.index))) continue;
    out.push({
      name: m[1]!,
      index: m.index,
      args: callArgs(lexed, m.index + m[0].length - 1),
    });
  }
  return out;
}

/** The value of property `key` in an object literal argument: its text, `key` itself for a shorthand, or undefined. */
function property(object: string, key: string): string | undefined {
  const body = /^\s*\{([\s\S]*)\}\s*$/.exec(object)?.[1];
  if (body === undefined) return undefined;
  for (const [a, b] of splitTop(body)) {
    const m = new RegExp(
      `^\\s*${escapeRegExp(key)}\\s*(?::\\s*([\\s\\S]*?))?\\s*$`,
    ).exec(body.slice(a, b));
    if (m) return m[1] ?? key;
  }
  return undefined;
}

/** Each named function or arrow function in `lexed`: its name, parameters and body range. */
function functions(
  lexed: Lexed,
): Array<{ name: string; params: string[]; start: number; end: number }> {
  const { masked } = lexed;
  const out: Array<{
    name: string;
    params: string[];
    start: number;
    end: number;
  }> = [];
  for (const m of masked.matchAll(
    /\b(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)|function\s+([A-Za-z_$][\w$]*)\s*(?=\())/g,
  )) {
    let open = m.index + m[0].length;
    if (m[1] !== undefined) {
      const init = initializerStart(masked, open);
      const paren =
        init === undefined
          ? null
          : /^(?:async\s*)?\(/.exec(masked.slice(init, init + 16));
      if (paren === null) continue;
      open = init! + paren[0].length - 1;
    }
    const close = closing(masked, open);
    const head = functionHead(masked, close);
    if (
      head === undefined ||
      (m[1] !== undefined && masked[head.body - 1] !== ">")
    )
      continue;
    const inner = masked.slice(open + 1, close - 1);
    const params = splitTop(inner)
      .map(([a, b]) => /^\s*([A-Za-z_$][\w$]*)/.exec(inner.slice(a, b))?.[1])
      .filter((p) => p !== undefined);
    const start =
      head.body +
      /^\s*/.exec(masked.slice(head.body, head.body + 256))![0].length;
    const end =
      masked[start] === "{"
        ? closing(masked, start)
        : expressionEnd(masked, start);
    out.push({ name: (m[1] ?? m[2])!, params, start, end });
  }
  return out;
}

/** Functions whose body joins the repository root with one of their parameters: `const read = (p) => readFileSync(join(root, p))`. */
function rootReaders(lexed: Lexed, roots: Set<string>): string[] {
  const out: string[] = [];
  const { masked, stripped } = lexed;
  for (const { name, params, start, end } of functions(lexed)) {
    const body = {
      masked: masked.slice(start, end),
      stripped: stripped.slice(start, end),
    };
    for (const call of masked
      .slice(start, end)
      .matchAll(/(?<![\w$])([A-Za-z_$][\w$.]*)\s*\(/g)) {
      const args = callArgs(body, call.index + call[0].length - 1).map((a) =>
        a.text.trim(),
      );
      if (
        roots.has(args[0] ?? "") &&
        args.slice(1).some((a) => params.includes(a))
      ) {
        out.push(name);
        break;
      }
    }
  }
  return out;
}

/** Whether a reader's argument ends in package.json or bun.lock: a literal, or a join or template ending in one. */
function endsInTarget(text: string): boolean {
  const value = literal(text);
  if (value !== undefined) return TARGET.test(value);
  return /["'`/](?:\.\/)?(?:package\.json|bun\.lock)["'`]\s*\)?\s*$/.test(
    text.trim(),
  );
}

/** Every read of the working-tree package.json or bun.lock in `source`; `file` (relative, `/`-separated) sets how far up the root is. */
export function violations(source: string, file?: string): string[] {
  const lexed = code(source);
  const depth = file === undefined ? 1 : file.split("/").length - 1;
  const roots = rootNames(lexed, depth);
  // What the declaration of `name` in scope at `at` binds it to. A parameter's value comes from its callers, which
  // often pass the outer constant of its name, so that one is assumed: over-reporting beats a missed read.
  const initializer = (name: string, at: number): string | undefined => {
    let binding = resolve(lexed, name, at);
    while (binding?.kind === "parameter")
      binding = resolve(lexed, name, binding.scope[0] - 1);
    return binding?.init;
  };
  const show = (index: number, args: Arg[]): string =>
    `${lexed.stripped.slice(index, lexed.stripped.indexOf("(", index))}(${args.map((a) => a.text.trim()).join(", ")})`.replace(
      /\s+/g,
      " ",
    );
  // A segment whose declaration in scope of the use binds it to literal path segments, none of them "." or "":
  // `const RULESET = join("packages", "ruleset")`.
  const fixed = (arg: Arg): boolean => {
    const binding = resolve(lexed, arg.text.trim(), arg.start);
    if (binding?.kind !== "const" || binding.init === undefined) return false;
    const init = binding.init;
    const parts = /^(?:path\s*\.\s*)?join\s*\(([\s\S]*)\)$/
      .exec(init)?.[1]
      ?.split(",") ?? [init];
    return parts.every((p) => /^[\w@-][\w@.-]*$/.test(literal(p) ?? ""));
  };
  const out: string[] = [];

  for (const { index, args } of calls(lexed, ANY_CALL)) {
    if (rootedTarget(args, roots, depth, fixed))
      out.push(`the working tree's file: \`${show(index, args)}\``);
  }
  for (const { name, index, args } of calls(lexed, FS_READ_CALL)) {
    if (TARGET.test(literal(args[0]?.text ?? "") ?? ""))
      out.push(
        `a path relative to the working directory: \`${show(index, args)}\``,
      );
    else if (
      COPIES.has(name) &&
      args[0] !== undefined &&
      isRoot(args[0].text, roots, depth)
    )
      out.push(`a copy of the working tree: \`${show(index, args)}\``);
  }
  const readers = rootReaders(lexed, roots);
  for (const reader of readers) {
    for (const { index, args } of calls(
      lexed,
      new RegExp(`(?<![\\w$])(${escapeRegExp(reader)})\\s*\\(`, "g"),
    )) {
      if (endsInTarget(args[0]?.text ?? ""))
        out.push(
          `the working tree's file through a helper: \`${show(index, args)}\``,
        );
    }
  }
  for (const { index, args } of calls(lexed, READ_PIN_CALL)) {
    if (args.length === 0 || isRoot(args[0]!.text, roots, depth))
      out.push(`the working tree's pin: \`${show(index, args)}\``);
  }
  const scripts = scriptsReadingPin();
  for (const { name, index, args } of calls(lexed, CHILD_PROCESS_CALL)) {
    if (
      /\.\s*$/.test(tail(lexed.masked, index)) &&
      (name === "exec" || name === "fork")
    )
      continue;
    const texts = args.flatMap((a) => [
      a.text,
      ...[...a.masked.matchAll(/[A-Za-z_$][\w$]*/g)].map(
        (n) => initializer(n[0], a.start + n.index) ?? "",
      ),
    ]);
    const script = scripts.find((s) =>
      texts.some((t) => new RegExp(`["'\`/]${escapeRegExp(s)}["'\`]`).test(t)),
    );
    if (script === undefined) continue;
    const options = args.find((a) => /^\s*\{/.test(a.text));
    const cwd =
      options === undefined ? undefined : property(options.text, "cwd");
    if (cwd === undefined)
      out.push(
        `${name}(…) runs scripts/${script}, which reads package.json, in the working directory`,
      );
    else if (
      isRoot(cwd, roots, depth) ||
      isRoot(initializer(cwd, options!.start) ?? "", roots, depth)
    )
      out.push(
        `${name}(…) runs scripts/${script}, which reads package.json, in the repository root`,
      );
  }
  return out;
}

/** The violations of each file under `dirs`, as `file: violation` lines. */
export function scan(
  dirs: string[],
  extensions: string[],
  base: string = root,
): string[] {
  return sourceFiles(dirs, extensions, base).flatMap((f) =>
    violations(readFileSync(join(base, f), "utf8"), f.split(sep).join("/")).map(
      (v) => `${f}: ${v}`,
    ),
  );
}
