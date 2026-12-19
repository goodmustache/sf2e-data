// SPDX-License-Identifier: Apache-2.0
// Reads and writes the reserved-terms list in the sweep's canonical form (DATA-032).
import { readFileSync } from "node:fs";
import { parseReservedTerms, type ReservedTerm } from "../reserved.ts";
import type { Change } from "./decide.ts";

export class ListError extends Error {}

/** The written form of a term: straight apostrophes, and one space for each run of whitespace. */
const canonical = (s: string): string =>
  s.replace(/\u2019/g, "'").replace(/\s+/g, " ");

/** Folds terms with the same canonical form (twins) into one entry; twins that disagree on value or pin are an error. */
function mergeTwins(terms: ReservedTerm[]): ReservedTerm[] {
  const seen = new Map<string, ReservedTerm>();
  for (const t of terms) {
    const term = canonical(t.term);
    const prior = seen.get(term);
    if (
      prior &&
      (prior.allowAsName !== t.allowAsName || prior.pinned !== t.pinned)
    ) {
      throw new ListError(
        `term ${JSON.stringify(term)} is listed twice (twins that differ only in apostrophes or whitespace) with a different allowAsName or pinned`,
      );
    }
    if (!prior)
      seen.set(term, {
        term,
        allowAsName: t.allowAsName,
        ...(t.pinned !== undefined ? { pinned: t.pinned } : {}),
      });
  }
  return [...seen.values()];
}

export function readList(path: string): {
  header: string;
  terms: ReservedTerm[];
} {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new ListError(
      `cannot read ${path}: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const { terms, issues } = parseReservedTerms(text, path);
  if (issues.length)
    throw new ListError(issues.map((i) => i.message).join("; "));
  let header = "";
  for (const line of text.split(/(?<=\n)/)) {
    if (!line.startsWith("#")) break;
    header += line;
  }
  return { header, terms: mergeTwins(terms) };
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function formatList(header: string, terms: ReservedTerm[]): string {
  const lines = mergeTwins(terms)
    .sort((a, b) => cmp(a.term, b.term))
    .map((t) => {
      for (const [what, s] of [
        ["term", t.term],
        ["pinned reason of term", t.pinned ?? ""],
      ] as const)
        if (!/^[\x20-\x7e]*$/.test(s))
          throw new ListError(
            `${what} ${JSON.stringify(t.term)} is not printable ASCII`,
          );
      return `- { term: ${JSON.stringify(t.term)}, allowAsName: ${t.allowAsName}${t.pinned !== undefined ? `, pinned: ${JSON.stringify(t.pinned)}` : ""} }\n`;
    });
  return header + lines.join("");
}

const where = (b: { book: string; page: string | null; id: string }): string =>
  `${b.book} p${b.page ?? "?"} ${b.id}`;

/** One report line: ids only, never corpus text. */
export function formatChange(c: Change): string {
  switch (c.op) {
    case "+":
      return `+ ${c.term} ${c.value} ${where(c.at)}`;
    case "-":
      return `- ${c.term} (${c.why})`;
    case "~":
      return `~ ${c.term} ${c.from}->${c.to}${c.at ? ` ${where(c.at)}` : ""}`;
    case "?":
      return `? ${c.term} lore lookup ${where(c.at)}`;
  }
}
