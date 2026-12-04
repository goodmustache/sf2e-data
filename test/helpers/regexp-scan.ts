// SPDX-License-Identifier: Apache-2.0
// A static scan for regular expressions built from text (RELEASE-009, DATA-021).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { escapeRegExp, replaceUntilStable } from "../../scripts/cli.mjs";
import { root } from "./workflow.js";

/** A source file without its comments and without the definition of `escapeRegExp`. */
export function code(source: string): string {
  return replaceUntilStable(source, /\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^.*(?:\bfunction escapeRegExp\b|\bescapeRegExp\s*=).*$/gm, "");
}

/** The text of the first argument of the call whose `(` is at `open`, or the rest of the text if it is unbalanced. */
function firstArgument(text: string, open: number): string {
  const closing: string[] = [];
  let i = open + 1;
  const start = i;
  const skipString = (quote: string): void => {
    for (i++; i < text.length && text[i] !== quote; i++) {
      if (text[i] === "\\") i++;
      else if (quote === "`" && text[i] === "$" && text[i + 1] === "{") {
        i++;
        skipBraces();
      }
    }
  };
  const skipBraces = (): void => {
    let depth = 0;
    for (; i < text.length; i++) {
      const c = text[i]!;
      if (c === '"' || c === "'" || c === "`") skipString(c);
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return;
    }
  };
  for (; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'" || c === "`") skipString(c);
    else if ("([{".includes(c)) closing.push(c);
    else if (")]}".includes(c)) {
      if (closing.length === 0) break;
      closing.pop();
    } else if (c === "," && closing.length === 0) break;
  }
  return text.slice(start, i).trim();
}

/** The `${…}` expressions of a template literal, with nested braces balanced. */
function interpolations(template: string): string[] {
  const found: string[] = [];
  for (let i = template.indexOf("${"); i !== -1; i = template.indexOf("${", i)) {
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

const SAFE_INTERPOLATION = [/^escapeRegExp\(.+\)$/s, /^[A-Z][A-Z0-9_]*$/, /^termPattern\(.+\)$/s];
const LITERAL = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/(?:[^/\\\n]|\\.)+\/[a-z]*)$/;
const TEMPLATE = /^`(?:[^`\\]|\\.)*`$/s;
const STUB_FIELD = /^[A-Za-z_$][\w$]*\.match$/;

/** Why a `RegExp(` argument is unsafe, or undefined if it is a pattern constant, a literal, or built only from escaped text. */
function problem(argument: string): string | undefined {
  if (STUB_FIELD.test(argument) || LITERAL.test(argument)) return undefined;
  if (TEMPLATE.test(argument)) {
    const bad = interpolations(argument).find((e) => !SAFE_INTERPOLATION.some((p) => p.test(e)));
    return bad === undefined ? undefined : `interpolates \`${bad}\``;
  }
  return "is not a literal, a template, or a stub match";
}

/** The replacement arguments that remove or unwrap: `""`, `" "` or `"$1"`. */
const REMOVAL = /^\s*,\s*(?:""|''|" "|' '|"\$1"|'\$1')\s*[,)]/;
/** Pattern sources of a tag (`<…>`, not a lookbehind or named group), a Markdown link, and a block comment. */
const CONSTRUCT = [/(?<!\(\?)<[\s\S]*>/, /\\\[[\s\S]*\\\]\\\(/, /\\\/\\\*/];

/** The source of a regex literal argument, or of the `const NAME = /…/` an all-caps argument names in `text`. */
function patternSource(text: string, argument: string): string | undefined {
  const literal = /^\/((?:[^/\\\n]|\\.)+)\/[a-z]*$/.exec(argument);
  if (literal) return literal[1];
  if (!/^[A-Z][A-Z0-9_]*$/.test(argument)) return undefined;
  return new RegExp(`\\b${escapeRegExp(argument)}\\s*=\\s*\\/((?:[^/\\\\\\n]|\\\\.)+)\\/[a-z]*`).exec(text)?.[1];
}

/** Every unsafe `RegExp(` call and every hand-written escape in `source`. */
export function violations(source: string): string[] {
  const text = code(source);
  const out: string[] = [];
  for (const m of text.matchAll(/\bRegExp\(/g)) {
    const argument = firstArgument(text, m.index + m[0].length - 1);
    const why = problem(argument);
    if (why !== undefined) out.push(`regular expression from \`${argument}\` ${why}`);
  }
  for (const m of text.matchAll(/\.replace\(\s*\/(?:[^/\\\n]|\\.)+\/[a-z]*\s*,\s*(["'`])\\\\/g)) {
    out.push(`hand-written escape ${m[0]}`);
  }
  for (const m of text.matchAll(/\.replace(?:All)?\(/g)) {
    const open = m.index + m[0].length - 1;
    const argument = firstArgument(text, open);
    const after = text.slice(open + 1 + text.slice(open + 1).indexOf(argument) + argument.length);
    if (!REMOVAL.test(after)) continue;
    const pattern = patternSource(text, argument);
    if (pattern !== undefined && CONSTRUCT.some((c) => c.test(pattern))) out.push(`one-pass removal of a tag, link or comment \`${argument}\``);
  }
  return out;
}

/** The files under `dirs` (relative to the repository root) that have the extension, skipping `node_modules`. */
export function sourceFiles(dirs: string[], extensions: string[]): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules" ? [] : e.isDirectory() ? walk(join(dir, e.name)) : extensions.some((x) => e.name.endsWith(x)) ? [join(dir, e.name)] : [],
    );
  return dirs.flatMap((d) => walk(join(root, d))).map((f) => relative(root, f));
}

/** The violations of each file under `dirs`, as `file: violation` lines. */
export function scan(dirs: string[], extensions: string[]): string[] {
  return sourceFiles(dirs, extensions).flatMap((f) => violations(readFileSync(join(root, f), "utf8")).map((v) => `${f}: ${v}`));
}
