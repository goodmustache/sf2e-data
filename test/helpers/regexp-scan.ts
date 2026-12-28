// SPDX-License-Identifier: Apache-2.0
// A static scan for regular expressions built from text (RELEASE-009, DATA-021).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { escapeRegExp } from "../../scripts/cli.mjs";
import { callArgs, lex, type Lexed } from "../../guard-git/source.mjs";
import { expressionEnd, initializerStart } from "../../guard-git/scope.mjs";
import { root } from "./workflow.ts";

/** The one file that defines `escapeRegExp`. */
export const ESCAPE_DEFINITION = "scripts/cli.mjs";
const DEFINES_ESCAPE =
  /^.*(?:\bfunction escapeRegExp\b|\bescapeRegExp\s*=(?!=)).*$/gm;

/**
 * The index after the definition statement that starts on the line at `start`: the closing brace of a `function`,
 * otherwise the first `;` outside brackets, or, if a line outside brackets is indented no deeper than the definition
 * first, the end of the line before it. Never the end of the text unless the definition runs to it.
 */
function definitionEnd(
  masked: string,
  start: number,
  isFunction: boolean,
): number {
  const lineStart = masked.lastIndexOf("\n", start - 1) + 1;
  const indent = /^[ \t]*/.exec(masked.slice(lineStart))![0].length;
  let depth = 0;
  for (let i = start; i < masked.length; i++) {
    const c = masked[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      depth--;
      if (depth < 0) return i;
      if (depth === 0 && isFunction && c === "}") return i + 1;
    } else if (c === ";" && depth === 0 && !isFunction) return i + 1;
    else if (c === "\n" && depth === 0 && i + 1 < masked.length) {
      const next = /^[ \t]*(\S?)/.exec(masked.slice(i + 1))!;
      if (next[1] !== "" && next[0].length - 1 <= indent) return i;
    }
  }
  return masked.length;
}

/** A source file read as code (comments and literal contents blanked); the definition of `escapeRegExp`, from its line to the end of its statement however it is wrapped, is blanked only in `scripts/cli.mjs`. */
export function code(source: string, file?: string): Lexed {
  const lexed = lex(source);
  let { stripped, masked } = lexed;
  if (file !== ESCAPE_DEFINITION) return { stripped, masked };
  for (const m of lexed.masked.matchAll(DEFINES_ESCAPE)) {
    const end = Math.max(
      m.index + m[0].length,
      definitionEnd(
        lexed.masked,
        m.index,
        /\bfunction\s+escapeRegExp\b/.test(m[0]),
      ),
    );
    const blank = lexed.masked.slice(m.index, end).replace(/[^\r\n]/g, " ");
    stripped = stripped.slice(0, m.index) + blank + stripped.slice(end);
    masked = masked.slice(0, m.index) + blank + masked.slice(end);
  }
  return { stripped, masked };
}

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
  /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/(?:[^/\\\n]|\\.)+\/[a-z]*)$/;
/** A template without interpolations. */
const PLAIN_TEMPLATE = /^`(?:[^`\\$]|\\.|\$(?!\{))*`$/;
const TEMPLATE = /^`(?:[^`\\]|\\.)*`$/s;
const STUB_FIELD = /^[A-Za-z_$][\w$]*\.match$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;
const SAFE_INITIALIZER =
  /^(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/(?:[^/\\\n]|\\.)+\/[a-z]*|`(?:[^`\\$]|\\.|\$(?!\{))*`)\s*(?:[;,)]|$)/;

/** Every declaration of `name` in the text, or none if it isn't declared (imported, a parameter): its keyword and its whole initializer expression, however a formatter wrapped it. */
function declarations(
  lexed: Lexed,
  name: string,
): Array<{ keyword: string; initializer: string }> {
  return [
    ...lexed.masked.matchAll(
      new RegExp(`\\b(const|let|var)\\s+${escapeRegExp(name)}\\b`, "g"),
    ),
  ].flatMap((m) => {
    const start = initializerStart(lexed.masked, m.index + m[0].length);
    return start === undefined
      ? []
      : [
          {
            keyword: m[1]!,
            initializer: lexed.stripped
              .slice(start, expressionEnd(lexed.masked, start))
              .trim(),
          },
        ];
  });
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

/** The file whose `termPattern` joins escaped words with `\\s+` (DATA-021); a function of that name elsewhere is unchecked. */
export const TERM_PATTERN_DEFINITION = "tools/reserved.ts";

/** Functions whose result is escaped text: `escapeRegExp`, and in TERM_PATTERN_DEFINITION, `termPattern`. */
const ESCAPING = /^(?:escapeRegExp|termPattern)\s*\(/;
const ESCAPE_REGEXP = /^escapeRegExp\s*\(/;

/** True if the expression is exactly one `escapeRegExp(...)` call, or `termPattern(...)` when `file` is TERM_PATTERN_DEFINITION: the parenthesis opened after the name closes at the end. */
function isEscapeCall(expression: string, file: string | undefined): boolean {
  const { masked } = lex(expression.trim());
  const open = (
    file === TERM_PATTERN_DEFINITION ? ESCAPING : ESCAPE_REGEXP
  ).exec(masked);
  if (open === null) return false;
  let depth = 0;
  for (let i = open[0].length - 1; i < masked.length; i++) {
    if ("([{".includes(masked[i]!)) depth++;
    else if (")]}".includes(masked[i]!) && --depth === 0)
      return (
        i === masked.length - 1 && masked.slice(open[0].length, i).trim() !== ""
      );
  }
  return false;
}

const REGEX_LITERAL = /^\/(?:[^/\\\n]|\\.)+\/[a-z]*\s*(?:[;,)]|$)/;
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
  if (
    !new RegExp(`[(,]\\s*${escapeRegExp(name)}\\s*:\\s*RegExp\\s*[,)]`).test(
      lexed.masked,
    )
  )
    return false;
  if (
    new RegExp(`[(,]\\s*${escapeRegExp(name)}\\s*:(?!\\s*RegExp\\s*[,)])`).test(
      lexed.masked,
    )
  )
    return false;
  return (
    declarations(lexed, name).length === 0 &&
    !new RegExp(`(?<![\\w$.])${escapeRegExp(name)}\\s*=(?![=>])`).test(
      lexed.masked,
    )
  );
}

/** Why a pattern argument is unsafe, or undefined if it is a literal, a constant holding one, a stub match, built only from escaped text, or the `source` of a constant regex literal. */
function problem(
  lexed: Lexed,
  argument: string,
  file: string | undefined,
): string | undefined {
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
      isEscapeCall(e, file) ||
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
    return /[\w\s<>&"'`!#%,:;=@~-]/.test(c) ? c : escapeRegExp(c);
  });
}

/** The pattern source of a regex literal or of `new RegExp("…")` at the start of `text`. */
function literalSource(text: string): string | undefined {
  const literal = /^\/((?:[^/\\\n]|\\.)+)\/[a-z]*/.exec(text);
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
export function violations(source: string, file?: string): string[] {
  const lexed = code(source, file);
  const out: string[] = [];
  if (
    file !== ESCAPE_DEFINITION &&
    [...lexed.masked.matchAll(DEFINES_ESCAPE)].length > 0
  )
    out.push(`escapeRegExp is defined outside ${ESCAPE_DEFINITION}`);
  for (const m of lexed.masked.matchAll(/(?<![\w$])RegExp\s*\(/g)) {
    const argument = callArgs(lexed, m.index + m[0].length - 1)[0];
    if (argument === undefined) continue;
    const why = problem(lexed, argument.text, file);
    if (why !== undefined)
      out.push(`regular expression from \`${argument.text}\` ${why}`);
  }
  for (const m of lexed.masked.matchAll(
    /\.\s*(?:match|matchAll|search)\s*\(/g,
  )) {
    const argument = callArgs(lexed, m.index + m[0].length - 1)[0];
    if (argument === undefined) continue;
    const why = problem(lexed, argument.text, file);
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
  return sourceFiles(dirs, extensions, base).flatMap((f) =>
    violations(readFileSync(join(base, f), "utf8"), f.split(sep).join("/")).map(
      (v) => `${f}: ${v}`,
    ),
  );
}
