// SPDX-License-Identifier: Apache-2.0
// The lint rule that reports code the source scanner misreads (GUARD-051).
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { lex } from "../source.mjs";
import { testEnv } from "./helpers/env.ts";
import { root } from "./helpers/repo.ts";
import { removeTempDirs, tempDir } from "./helpers/temp.ts";

vi.setConfig({ testTimeout: 30_000 });
afterAll(removeTempDirs);

const RULE = "guard-git(scanner-agrees)";

/**
 * The rule's reports on the files of `dir`, by file name: each the line and what the scanner does there. Throws on any
 * other diagnostic, such as a crash of the rule or a syntax error, unless `otherRules` says that `config` has more rules.
 */
function lint(
  dir: string,
  config: string,
  otherRules = false,
): Record<string, string[]> {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [
      "--no-env-file",
      join(root, "node_modules/oxlint/bin/oxlint"),
      ...["-c", config, "-f", "json", "."],
    ],
    { cwd: dir, encoding: "utf8", env: testEnv() },
  );
  if (!stdout.startsWith("{")) throw new Error(stdout + stderr);
  const { diagnostics } = JSON.parse(stdout) as {
    diagnostics: Array<{
      code?: string;
      message: string;
      filename: string;
      labels: Array<{ span: { line: number } }>;
    }>;
  };
  const reports: Record<string, string[]> = {};
  for (const { code, message, filename, labels } of diagnostics) {
    if (code !== RULE) {
      if (otherRules) continue;
      throw new Error(`${filename}: ${message}`);
    }
    const problem = /source scanner (.*?), so/.exec(message)?.[1] ?? message;
    (reports[filename] ??= []).push(`${labels[0]!.span.line}: ${problem}`);
  }
  return reports;
}

/** Module source that stands in for a scanner module. */
interface Scanner {
  scope?: string;
  source?: string;
}

/** The rule's reports on `files`, with the given modules in place of the real scanner's. */
function lintFiles(
  files: Record<string, string>,
  scanner: Scanner = {},
): Record<string, string[]> {
  const plugin = tempDir("scanner-plugin-");
  copyFileSync(
    join(root, "oxlint-scanner.mjs"),
    join(plugin, "oxlint-scanner.mjs"),
  );
  copyFileSync(join(root, "source.mjs"), join(plugin, "real-source.mjs"));
  for (const module of ["scope", "source"] as const) {
    const replacement = scanner[module];
    const target = join(plugin, `${module}.mjs`);
    if (replacement === undefined)
      copyFileSync(join(root, `${module}.mjs`), target);
    else writeFileSync(target, replacement);
  }
  const config = join(plugin, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      categories: { correctness: "off" },
      plugins: [],
      jsPlugins: ["./oxlint-scanner.mjs"],
      rules: { "guard-git/scanner-agrees": "error" },
    }),
  );
  const dir = tempDir("scanner-files-");
  for (const [file, text] of Object.entries(files))
    writeFileSync(join(dir, file), text);
  return lint(dir, config);
}

/** The reports on each source, in the order given. */
function lintSources(sources: string[], scanner?: Scanner): string[][] {
  const reports = lintFiles(
    Object.fromEntries(sources.map((source, i) => [`${i}.ts`, source])),
    scanner,
  );
  return sources.map((_, i) => reports[`${i}.ts`] ?? []);
}

/** Ends everything at the first comma, semicolon or line break. */
const ENDS_EARLY = `
export const expressionEnd = (masked, start) =>
  start + masked.slice(start).search(/[,;\\n]|$/);
export const statementEnd = ({ masked }, from) => expressionEnd(masked, from);
export const arrowEnd = ({ masked }, from) =>
  expressionEnd(masked, from + masked.slice(from).search(/\\S/));
`;

/** Ends everything at the end of the source. */
const ENDS_LATE = `
export const expressionEnd = (masked) => masked.length;
export const statementEnd = ({ masked }) => masked.length;
export const arrowEnd = statementEnd;
`;

/** Reads no literal: every one is code. */
const BLANKS_NOTHING = `
export const lex = (source) => ({ stripped: source, masked: source });
`;

/** Reads a quote in a regular expression as the start of a string. */
const BLANKS_AFTER_QUOTE = `
export const lex = (source) => {
  const masked = source.replace(/".*/, (rest) => '"' + " ".repeat(rest.length - 1));
  return { stripped: source, masked };
};
`;

/** Blanks the code between the comments `[` and `]`. */
const BLANKS_MARKED = `
import { lex as real } from "./real-source.mjs";
export const lex = (source) => {
  let { stripped, masked } = real(source);
  for (const { index, 0: { length } } of source.matchAll(/[/][*][[][*][/].*?[/][*][\\]][*][/]/gs))
    masked = masked.slice(0, index) + " ".repeat(length) + masked.slice(index + length);
  return { stripped, masked };
};
`;

describe("the scanner lint rule", () => {
  it("[GUARD-051] is not taken to agree when it throws or the source does not parse", () => {
    const source = `export const lex = () => { throw new Error("no lex"); };`;
    expect(() => lintSources(["f();"], { scope: ENDS_LATE, source })).toThrow(
      "no lex",
    );
    expect(() => lintSources(["f(;"], { scope: ENDS_LATE })).toThrow("0.ts: ");
  });

  it("[GUARD-051] imports only the scanner", () => {
    const { stripped } = lex(
      readFileSync(join(root, "oxlint-scanner.mjs"), "utf8"),
    );
    expect(
      [...stripped.matchAll(/\b(?:from|import|require)\b\W*"([^"]*)"/g)].map(
        (m) => m[1],
      ),
    ).toEqual(["./scope.mjs", "./source.mjs"]);
  });

  it("[GUARD-051] reports a value or body that the scanner ends too early", () => {
    const cases: Array<[string, string[]]> = [
      [
        "f((a) => new Map<K, V>(a));",
        ["1: ends this arrow function body too early"],
      ],
      ["f((a) => `\n${a}`);", ["1: ends this arrow function body too early"]],
      [
        "f((a) => { g(a);\n });",
        ["1: ends this arrow function body too early"],
      ],
      [
        "for (const a of b)\n  if (c)\n    f(a);",
        ["2: ends this loop body too early"],
      ],
      ["for (const a in b) f(a,\n a);", ["1: ends this loop body too early"]],
      ["for (;;) f(1, 2);", ["1: ends this loop body too early"]],
      ["const m = new Map<K, V>();", ["1: ends this declared value too early"]],
      ["let m = new Map<K, V>();", ["1: ends this declared value too early"]],
      ["var m = new Map<K, V>();", ["1: ends this declared value too early"]],
      ["x = new Map<K, V>();", ["1: ends this assigned value too early"]],
      ["x += f<K, V>();", ["1: ends this assigned value too early"]],
      ["x ??= new Map<K, V>();", ["1: ends this assigned value too early"]],
      [
        "f({\n  p: new Map<K, V>() });",
        ["2: ends this property value too early"],
      ],
    ];
    expect(
      lintSources(
        cases.map(([source]) => source),
        { scope: ENDS_EARLY },
      ),
    ).toEqual(cases.map(([, reports]) => reports));
  });

  it("[GUARD-051] reports a value or body that the scanner ends too late", () => {
    const cases: Array<[string, string[]]> = [
      ["c ? (a) => 2 : a;", ["1: ends this arrow function body too late"]],
      ["for (;;) f();\ng();", ["1: ends this loop body too late"]],
      ["const m = 1;\ng();", ["1: ends this declared value too late"]],
      ["x = 1;\ng();", ["1: ends this assigned value too late"]],
      ["f({ p: 1 });", ["1: ends this property value too late"]],
    ];
    expect(
      lintSources(
        cases.map(([source]) => source),
        { scope: ENDS_LATE },
      ),
    ).toEqual(cases.map(([, reports]) => reports));
  });

  it("[GUARD-051] reports a literal whose text the scanner does not blank", () => {
    const cases: Array<[string, string[]]> = [
      ["f(p / /q/.exec(s).length);", ["1: misreads this regular expression"]],
      ['f("a");', ["1: misreads this string"]],
      ['type A = "a";', ["1: misreads this string"]],
      ["f(`a${b}`);", ["1: misreads this template"]],
      ["f(`${b}c${d}`);", ["1: misreads this template"]],
      ["f(`${b}\n c`);", ["1: misreads this template"]],
      ['f("", `${b}`, 1);', []],
    ];
    expect(
      lintSources(
        cases.map(([source]) => source),
        { scope: ENDS_LATE, source: BLANKS_NOTHING },
      ),
    ).toEqual(cases.map(([, reports]) => reports));
  });

  it("[GUARD-051] reports a literal whose end the scanner misses, once with the code after it", () => {
    const cases: Array<[string, string[]]> = [
      ['[.../"/.exec(s)];\na;', ["1: misreads this regular expression"]],
      ['f("b", c);\na;', ["1: misreads this string"]],
      ['f(`"`, c);\na;', ["1: misreads this template"]],
    ];
    expect(
      lintSources(
        cases.map(([source]) => source),
        { scope: ENDS_LATE, source: BLANKS_AFTER_QUOTE },
      ),
    ).toEqual(cases.map(([, reports]) => reports));
  });

  it("[GUARD-051] reports each run of code that the scanner blanks, once", () => {
    const text = "1: reads this code as text";
    const cases: Array<[string, string[]]> = [
      ["f(a, /*[*/b/*]*/);", [text]],
      ["f(a/*[*/,/*]*/ b);", [text]],
      ["f(a, /*[*/2/*]*/);", [text]],
      ["f(a)/*[*/[/*]*/b];", [text]],
      ["f(a, /*[*/this/*]*/);", [text]],
      ["class A { /*[*/#b/*]*/; }", [text]],
      ["f(/*[*/of / 2, 6/*]*/ / 3);", [text]],
      ['f(/*[*/a, "b", c/*]*/);', [text]],
      ["f(/*[*/a/*]*/, /*[*/b/*]*/);", [text, text]],
      ["f(a,\n  /*[*/b,\n  c/*]*/);", ["2: reads this code as text"]],
    ];
    expect(
      lintSources(
        cases.map(([source]) => source),
        { scope: ENDS_LATE, source: BLANKS_MARKED },
      ),
    ).toEqual(cases.map(([, reports]) => reports));
  });

  it("[GUARD-051] reports JSX that the scanner misreads, but not its text", () => {
    const text = "1: reads this code as text";
    const cases: Array<[string, string[]]> = [
      ["f(<>/*[*/</>, <>/*]*/</>);", [text]],
      ["f(< /*[*/a/*]*/ b />);", [text]],
      ["f(<a /*[*/b/*]*/ />);", [text]],
      ['f(<a b="c"/*[*/ d/*]*/ />);', [text]],
      ['f(<a b=/*[*/"c"/*]*/ />);', ["1: misreads this string"]],
      ["f(<a>b, c {/*[*/d/*]*/} e</a>);", [text]],
      ['f(<a>{b}"c" = "d"</a>);', []],
    ];
    const reports = lintFiles(
      Object.fromEntries(cases.map(([source], i) => [`${i}.tsx`, source])),
      { scope: ENDS_LATE, source: BLANKS_MARKED },
    );
    expect(cases.map((_, i) => reports[`${i}.tsx`] ?? [])).toEqual(
      cases.map(([, expected]) => expected),
    );
  });

  it("[GUARD-051] checks every JS and TS file, and no other file Oxlint parses", () => {
    const scripts = ["js", "jsx", "cjs", "mjs", "ts", "tsx", "cts", "mts"].map(
      (extension) => `a.${extension}`,
    );
    const component = '<script lang="ts">\nf("a");\n</script>\n';
    const files = {
      ...Object.fromEntries(scripts.map((file) => [file, 'f("a");'])),
      "a.svelte": component,
      "a.vue": component,
    };
    expect(
      lintFiles(files, { scope: ENDS_LATE, source: BLANKS_NOTHING }),
    ).toEqual(
      Object.fromEntries(
        scripts.map((file) => [file, ["1: misreads this string"]]),
      ),
    );
  });

  it("[GUARD-051] tokenizes each file once", () => {
    const once = `
import { lex as real } from "./real-source.mjs";
const seen = new Set();
export const lex = (source) => {
  if (seen.has(source)) return { stripped: source, masked: source };
  seen.add(source);
  return real(source);
};
`;
    const source = 'f("a", `b`, /c/);\nf("d");';
    expect(lintSources([source], { scope: ENDS_LATE, source: once })).toEqual([
      [],
    ]);
    // The stand-in shows a second call: the same text in a second file.
    expect(
      lintSources([source, source], { scope: ENDS_LATE, source: once }).flat()
        .length,
    ).toBe(4);
  });

  it("[GUARD-051] reports nothing where the scanner and the parser agree", () => {
    const sources = [
      "f((a) => new Map<K, V>(a));",
      "f((a) => `\n${a}`);",
      "for (const a of b)\n  if (c)\n    f(a);",
      "const m = new Map<K, V>();",
      'const y = 1, x = [.../"/.exec(s)], a = 1;',
      "const n = p / /q/.exec(s).length;",
      "f(c ? (a) => 2 : a);",
      "x = ((1, 2));",
      "const a = (b, c), d = (\n  1\n);",
      "f({ p: (1, 2), q: 1, r, s() {}, get t() { return 1; } });",
      "f(() => ({ a: 1 }), (b) => (b, 1), (c) => { g(c); }, async () => 1);",
      "const a = /* , */ (1 /* ; */) // it's\n  + 2;",
      "class A { #b = 1; \\u0063 = this.#b; }",
      "for (;;) { f(); }",
      "for (;;);",
      "for (;;) f()\ng();",
      "for (const a of b) (c)(a), d(a) ;",
      "({ a, b: c = 1, ...d } = e);",
      'f("\u{1F600}", "it\'s", \'"\', /[/"]/gu, `a${`b${"c"}`}d`);',
      "\uFEFFconst a = `b\r\n${c}\r\nd`;\r\nf(a);\r\n",
    ];
    expect(lintSources(sources)).toEqual(sources.map(() => []));
    const jsx = `f(<a b="c, d" e='"' f={1}>b, {"c"} d</a>);`;
    expect(lintFiles({ "a.tsx": jsx })).toEqual({});
  });

  it("[GUARD-051] is on in this repository's lint config", () => {
    const dir = tempDir("scanner-config-");
    writeFileSync(
      join(dir, "misread.ts"),
      "export const f = [(a: number) => a < b, c > [d]];\n",
    );
    expect(lint(dir, join(root, ".oxlintrc.json"), true)).toEqual({
      "misread.ts": ["1: ends this arrow function body too late"],
    });
  });
});
