// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach } from "vitest";

const created: string[] = [];
afterEach(() => {
  while (created.length) rmSync(created.pop()!, { recursive: true, force: true });
});

/** Creates a temp directory populated with `files` (relative path -> contents). */
export function tempTree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "sf2e-data-test-"));
  created.push(dir);
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), contents);
  }
  return dir;
}

export const SOURCE = `id: demo
title: Demo Source
kind: RULEBOOK
publisher: Example Publisher
license: ORC
attribution: "Demo Source © 2026 Example Publisher, Author: A. Writer"
trademarkNotice: Demo is a trademark of Example Publisher.
authors: [A. Writer]
`;

export const RELEASE = (date: string): string => `sourceId: demo
releaseDate: "${date}"
label: Printing ${date}
`;

export const ENTITY = (id: string, date = "2026-01-01", origin = "ORIGINAL"): string => `id: ${id}
type: ${id.split(".")[0]}
name: Example
level: 1
text:
  - origin: ${origin}
    markdown: Some invented rules text.
provenance:
  sourceId: demo
  releaseDate: "${date}"
`;

/** A valid one-source, one-release, one-entity tree; extend or overwrite paths as needed. */
export function validTree(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "demo/source.yaml": SOURCE,
    "demo/2026-01-01/release.yaml": RELEASE("2026-01-01"),
    "demo/2026-01-01/entities/feat/feat.example.yaml": ENTITY("feat.example"),
    ...extra,
  };
}
