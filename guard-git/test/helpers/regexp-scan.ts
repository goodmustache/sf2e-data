// SPDX-License-Identifier: Apache-2.0
// A static scan for regular expressions built from text (GUARD-010).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { callArgs, lex, type Lexed } from "../../source.mjs";
import { root } from "./repo.ts";

/** A source file read as code: comments and the contents of literals blanked. */
export const code = lex;

/** The `${…}` expressions of a template literal, with nested braces balanced. */
function interpolations(template: string): string[] {
  const found: string[] = [];
  for (
    let i = template.indexOf("${");
    i !== -1;
    i = template.indexOf("${", i)
  ) {
    let depth = 0;
    let j = i + 1;
    for (; j < template.length; j++) {
      if (template[j] === "{") depth++;
      else if (template[j] === "}" && --depth === 0) break;
    }
    found.push(template.slice(i + 2, j).trim());
    i = j;
  }
  return found;
}

const LITERAL =
  /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*)$/;
/** A template without interpolations. */
const PLAIN_TEMPLATE = /^`(?:[^`\\$]|\\.|\$(?!\{))*`$/;
const TEMPLATE = /^`(?:[^`\\]|\\.)*`$/s;
const STUB_FIELD = /^[A-Za-z_$][\w$]*\.match$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const SAFE_INITIALIZER =
  /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*|`(?:[^`\\$]|\\.|\$(?!\{))*`)\s*(?:[;,)]|$)/;

/** Every declaration of `name` in the text, or none if it isn't declared (imported, a parameter): its keyword and the first line of its initializer. */
function declarations(
  lexed: Lexed,
  name: string,
): Array<{ keyword: string; initializer: string }> {
  return [
    ...lexed.masked.matchAll(
      /\b(const|let|var)\s+([\w$]+)\b\s*(?::[^=;]+)?=(?!=)\s*/g,
    ),
  ]
    .filter((m) => m[2] === name)
    .map((m) => ({
      keyword: m[1]!,
      initializer: lexed.stripped
        .slice(m.index + m[0].length)
        .split("\n", 1)[0]!,
    }));
}

const initializers = (lexed: Lexed, name: string): string[] =>
  declarations(lexed, name).map((d) => d.initializer);

/** True if every declaration of `name` has a regex literal, a string or a plain template as its initializer, or with `built`, a `RegExp(` call, which is checked where it is written. With `constOnly`, every declaration must also be a `const`. */
function isLiteralConstant(
  lexed: Lexed,
  name: string,
  built = false,
  constOnly = false,
): boolean {
  const found = declarations(lexed, name);
  return (
    found.length > 0 &&
    found.every(
      (d) =>
        (!constOnly || d.keyword === "const") &&
        (SAFE_INITIALIZER.test(d.initializer) ||
          (built && /^new\s+RegExp\(/.test(d.initializer))),
    )
  );
}

const REGEX_LITERAL =
  /^\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*\s*(?:[;,)]|$)/;
const SOURCE_OF = /^([A-Za-z_$][\w$]*)\.source$/;

/** True if the argument is `name.source` and every declaration of `name` is a `const` bound to a regex literal. */
function isLiteralSource(lexed: Lexed, argument: string): boolean {
  const name = SOURCE_OF.exec(argument)?.[1];
  if (name === undefined) return false;
  const found = declarations(lexed, name);
  return (
    found.length > 0 &&
    found.every(
      (d) => d.keyword === "const" && REGEX_LITERAL.test(d.initializer),
    )
  );
}

/**
 * True if `name` is only ever a parameter typed exactly `RegExp`, never declared or assigned in the text: a
 * RegExp value comes from a regex literal or a `RegExp(` call, and the scan checks each where it is written.
 */
function isRegExpParameter(lexed: Lexed, name: string): boolean {
  const annotations = [
    ...lexed.masked.matchAll(/[(,]\s*([\w$]+)\s*:(\s*RegExp\s*[,)])?/g),
  ].filter((m) => m[1] === name);
  if (
    !annotations.some((m) => m[2] !== undefined) ||
    annotations.some((m) => m[2] === undefined)
  )
    return false;
  const assigned = [
    ...lexed.masked.matchAll(/(?<![\w$.])([\w$]+)\s*=(?![=>])/g),
  ].some((m) => m[1] === name);
  return declarations(lexed, name).length === 0 && !assigned;
}

/** Why a pattern argument is unsafe, or undefined if it is a literal, a constant holding one, a stub match, built only from escaped text, or the `source` of a constant regex literal. */
function problem(lexed: Lexed, argument: string): string | undefined {
  if (isLiteralSource(lexed, argument)) return undefined;
  if (
    STUB_FIELD.test(argument) ||
    LITERAL.test(argument) ||
    PLAIN_TEMPLATE.test(argument) ||
    /^new\s+RegExp\(/.test(argument)
  )
    return undefined;
  if (
    IDENTIFIER.test(argument) &&
    isLiteralConstant(lexed, argument, true, true)
  )
    return undefined;
  if (IDENTIFIER.test(argument) && isRegExpParameter(lexed, argument))
    return undefined;
  if (TEMPLATE.test(argument)) {
    const safe = (e: string): boolean =>
      isLiteralSource(lexed, e) ||
      (CONSTANT.test(e) && isLiteralConstant(lexed, e, false, true));
    const bad = interpolations(argument).find((e) => !safe(e));
    return bad === undefined ? undefined : `interpolates \`${bad}\``;
  }
  return "is not a literal, a template, or a stub match";
}

const FUNCTION = /^(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/;
const STRING_REMOVAL = /^(["'`])(?:\s|\$(?:\d|&|<\w+>))*\1/;
const EMPTY = /^(["'`])\1$/;

/** True if the replacement argument removes or unwraps: only whitespace or group references, or a function that returns `""`. */
function removes(replacement: string): boolean {
  if (STRING_REMOVAL.test(replacement)) return true;
  if (!FUNCTION.test(replacement)) return false;
  const arrow = /=>\s*([\s\S]*)$/.exec(replacement);
  if (arrow !== null && !arrow[1]!.startsWith("{"))
    return EMPTY.test(arrow[1]!.trim());
  return /\breturn\s*(["'`])\1\s*[;}]/.test(replacement);
}
/** Pattern sources of a tag (`<…>`, not a lookbehind or named group), a Markdown link, a block comment, and an escaped-parenthesis group. */
const CONSTRUCT = [
  /(?<!\(\?)<[\s\S]*>/,
  /\\\[[\s\S]*\\\]\\\(/,
  /\\\/\\\*/,
  /\\\([\s\S]*\\\)/,
];

/** `source` with each character class emptied, so `[&<>"']` is not read as a tag. */
function outsideClasses(source: string): string {
  return source.replace(/\\.|\[(?:[^\]\\]|\\.)*\]/g, (m) => {
    if (/^\\/.test(m)) return m;
    const single = /^\[(?:([^\]\\^])|\\(.))\]$/.exec(m);
    if (single === null) return "[]";
    const c = single[1] ?? single[2]!;
    return /[\w\s<>&"'`!#%,:;=@~-]/.test(c) ? c : String.fromCharCode(0x5c) + c;
  });
}

/** The pattern source of a regex literal or of `new RegExp("…")` at the start of `text`. */
function literalSource(text: string): string | undefined {
  const literal = /^\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/[a-z]*/.exec(
    text,
  );
  if (literal) return literal[1];
  const built =
    /^new\s+RegExp\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)')/.exec(
      text,
    );
  return built === null
    ? undefined
    : (built[1] ?? built[2]!).replace(/\\(.)/g, "$1");
}

/** The source of a regex literal or `new RegExp("…")` argument, or of the one a constant named by the argument holds. */
function patternSource(lexed: Lexed, argument: string): string | undefined {
  const direct = literalSource(argument);
  if (direct !== undefined) return direct;
  if (!IDENTIFIER.test(argument)) return undefined;
  return initializers(lexed, argument)
    .map(literalSource)
    .find((p) => p !== undefined);
}

/** Every unsafe `RegExp(`, `match`, `search` and `matchAll` call and every hand-written escape in `source`. */
export function violations(source: string): string[] {
  const lexed = code(source);
  const out: string[] = [];
  for (const m of lexed.masked.matchAll(/(?<![\w$])RegExp\s*\(/g)) {
    const argument = callArgs(lexed, m.index + m[0].length - 1)[0];
    if (argument === undefined) continue;
    const why = problem(lexed, argument.text);
    if (why !== undefined)
      out.push(`regular expression from \`${argument.text}\` ${why}`);
  }
  for (const m of lexed.masked.matchAll(
    /\.\s*(?:match|matchAll|search)\s*\(/g,
  )) {
    const argument = callArgs(lexed, m.index + m[0].length - 1)[0];
    if (argument === undefined) continue;
    const why = problem(lexed, argument.text);
    if (why !== undefined)
      out.push(
        `pattern \`${argument.text}\` of ${m[0].replace(/\s+/g, "")} ${why}`,
      );
  }
  for (const m of lexed.masked.matchAll(/\.\s*replace(?:All)?\s*\(/g)) {
    const [pattern, replacement] = callArgs(lexed, m.index + m[0].length - 1);
    if (pattern === undefined || replacement === undefined) continue;
    if (LITERAL.test(pattern.text) && /^["'`]\\\\/.test(replacement.text))
      out.push(
        `hand-written escape ${m[0]}${pattern.text}, ${replacement.text}`,
      );
    if (FUNCTION.test(replacement.text) && /["'`]\\\\/.test(replacement.text))
      out.push(
        `hand-written escape ${m[0]}${pattern.text}, ${replacement.text}`,
      );
    if (!removes(replacement.text)) continue;
    const source = patternSource(lexed, pattern.text);
    if (
      source !== undefined &&
      CONSTRUCT.some((c) => c.test(outsideClasses(source)))
    )
      out.push(
        `one-pass removal of a tag, link or comment \`${pattern.text}\``,
      );
  }
  return out;
}

/** The files under `dirs` (relative to `base`, the repository root by default) that have the extension, skipping `node_modules`. */
export function sourceFiles(
  dirs: string[],
  extensions: string[],
  base: string = root,
): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules"
        ? []
        : e.isDirectory()
          ? walk(join(dir, e.name))
          : extensions.some((x) => e.name.endsWith(x))
            ? [join(dir, e.name)]
            : [],
    );
  return dirs.flatMap((d) => walk(join(base, d))).map((f) => relative(base, f));
}

/** The violations of each file under `dirs`, as `file: violation` lines. */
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
