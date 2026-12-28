// SPDX-License-Identifier: Apache-2.0
import type { Manifest } from "./types.ts";

/** The README of the corpus root: usage, the books, and the handling rule. */
export function renderReadme(manifest: Manifest): string {
  const rows = manifest.sources.map(
    (s) =>
      `| ${s.id} | ${s.title} | ${s.kind} | ${s.pdfPages} | ${s.counts["blocks"] ?? 0} |`,
  );
  return [
    "# Starfinder corpus",
    "",
    "Annotated text of the rulebook PDFs, written by `bun run extract` in sf2e-data. Every folder here is generated; rebuild it instead of editing it.",
    "",
    "Note: class is a heuristic, not legal clearance; never paste corpus text into repos, issues, PRs.",
    "",
    "## Usage",
    "",
    "- `bun run corpus find <name>` finds an entry by name.",
    "- `bun run corpus grep <phrase>` searches the text.",
    "- `bun run corpus page <book> <page>` shows a printed page.",
    "- `bun run corpus show <id>` shows one entry.",
    "- `bun run corpus blocks <book>` lists a book's blocks, filtered by page, heading, entry or kind.",
    "- `bun run corpus cite <id>` prints the `Rules:` line of an entry or a block.",
    "- `bun run corpus check-citations <path>` checks citations.",
    "- `bun run corpus errata <id>` lists the errata that apply to an entry.",
    "",
    "Each book folder holds `toc.md`, `blocks.jsonl` and one Markdown file per section. `corpus.sqlite` is the search index and `manifest.json` records how each book was built.",
    "",
    "## Books",
    "",
    "| id | title | kind | PDF pages | blocks |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
