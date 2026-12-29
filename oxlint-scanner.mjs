// SPDX-License-Identifier: Apache-2.0
// An Oxlint plugin (GUARD-051) that reports code the source scanner (source.mjs, scope.mjs) reads differently from
// Oxlint's parser, because a static scan built on the scanner can miss code there without a sign.
import { arrowEnd, expressionEnd, statementEnd } from "./scope.mjs";
import { lex } from "./source.mjs";

/** The files the scanner reads. Oxlint also passes a component file's script to a plugin, without the rest of the file. */
const SCANNED = /\.[cm]?[jt]sx?$/i;

/** The offset after the last character before `end` that is not white space. */
function trimEnd(masked, end) {
  while (end > 0 && /\s/.test(masked[end - 1])) end--;
  return end;
}

/** `trimEnd`, also without the `;` that ends a statement: whether that is part of the statement makes no difference. */
function trimStatement(masked, end) {
  while (end > 0 && /[\s;]/.test(masked[end - 1])) end--;
  return end;
}

/** The range of `node` with the parentheses around it, which the syntax tree leaves out. */
function withParentheses(masked, node) {
  let [start, end] = node.range;
  for (;;) {
    const open = trimEnd(masked, start) - 1;
    let close = end;
    while (close < masked.length && /\s/.test(masked[close])) close++;
    if (masked[open] !== "(" || masked[close] !== ")") return [start, end];
    [start, end] = [open, close + 1];
  }
}

/** What a token that isn't code is, or undefined for code. */
function kindOf({ type }, previous) {
  if (type === "String") return "string";
  if (type === "Template") return "template";
  if (type === "RegularExpression") return "regular expression";
  // Oxlint gives a quoted attribute value the type of the text between tags. Only the value follows an `=` token.
  if (type === "JSXText") return previous.value === "=" ? "string" : "JSX text";
}

/** True if `masked` holds the literal `text` as its delimiters, with only white space between them. */
function holdsLiteral(masked, text, kind) {
  let close = text.length - 1;
  if (kind === "regular expression") close = text.lastIndexOf("/");
  else if (kind === "template" && text.endsWith("${")) close--;
  return (
    masked[0] === text[0] &&
    !/\S/.test(masked.slice(1, close)) &&
    masked.slice(close) === text.slice(close)
  );
}

const scannerAgrees = {
  meta: {
    type: "problem",
    docs: {
      description: "Report code that guard-git's source scanner misreads",
    },
  },
  create(context) {
    if (!SCANNED.test(context.filename)) return {};
    const { text } = context.sourceCode;
    const lexed = lex(text);
    const { masked } = lexed;

    const report = (node, problem) =>
      context.report({
        node,
        message: `guard-git's source scanner ${problem}, so a static scan can miss code here. Write it another way.`,
      });

    /** Compares where the scanner ends `node` with where it ends. */
    const compare = (node, what, scanned, parsed) => {
      if (scanned !== parsed)
        report(
          node,
          `ends this ${what} too ${scanned < parsed ? "early" : "late"}`,
        );
    };

    const value = (node, what) => {
      const [start, end] = withParentheses(masked, node);
      const scanned = trimEnd(masked, expressionEnd(masked, start));
      compare(node, what, scanned, end);
    };

    const loop = ({ body }) => {
      if (body.type === "BlockStatement") return;
      const [start, end] = body.range;
      const scanned = trimStatement(masked, statementEnd(lexed, start));
      compare(body, "loop body", scanned, trimStatement(masked, end));
    };

    /** Reports each run of tokens that `masked` doesn't hold as it should, at its first token. */
    const tokens = ({ tokens }) => {
      let agreed = true;
      let previous;
      for (const token of tokens) {
        const kind = kindOf(token, previous);
        previous = token;
        if (kind === "JSX text") continue;
        const [start, end] = token.range;
        const parsed = text.slice(start, end);
        const scanned = masked.slice(start, end);
        const agrees = kind
          ? holdsLiteral(scanned, parsed, kind)
          : scanned === parsed;
        if (agreed && !agrees)
          report(
            token,
            kind ? `misreads this ${kind}` : "reads this code as text",
          );
        agreed = agrees;
      }
    };

    return {
      Program: tokens,
      VariableDeclarator(node) {
        if (node.init) value(node.init, "declared value");
      },
      Property(node) {
        if (
          node.parent.type === "ObjectExpression" &&
          node.kind === "init" &&
          !node.method &&
          !node.shorthand
        )
          value(node.value, "property value");
      },
      AssignmentExpression(node) {
        value(node.right, "assigned value");
      },
      ArrowFunctionExpression({ body }) {
        const [start, end] = withParentheses(masked, body);
        const scanned = arrowEnd(lexed, trimEnd(masked, start));
        compare(body, "arrow function body", trimEnd(masked, scanned), end);
      },
      ForStatement: loop,
      ForInStatement: loop,
      ForOfStatement: loop,
    };
  },
};

export default {
  meta: { name: "guard-git" },
  rules: { "scanner-agrees": scannerAgrees },
};
