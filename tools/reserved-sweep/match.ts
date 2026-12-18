// SPDX-License-Identifier: Apache-2.0
import type { SweepBlock } from "./corpus.ts";
import type { MechBlock } from "./mechanics.ts";
import { findWord } from "./text.ts";

export interface Hits {
  own: number;
  shielded: number;
  first?: SweepBlock;
}

/**
 * Whole-word hits of every term, longest first. Name blocks match case-insensitively. A hit starting inside the span
 * of an earlier (longer) hit in the same block is shielded and not counted as own.
 */
export function matchTerms(
  mech: MechBlock[],
  terms: string[],
): Map<string, Hits> {
  const hits = new Map<string, Hits>();
  for (const t of terms) if (!hits.has(t)) hits.set(t, { own: 0, shielded: 0 });
  const ordered = [...hits.keys()].sort((a, b) => b.length - a.length);
  const lowered = ordered.map((t) => t.toLowerCase());
  for (const m of mech) {
    const hay = m.name ? m.text.toLowerCase() : m.text;
    if (hay.length !== m.text.length) continue;
    const cov = new Uint8Array(hay.length);
    for (let k = 0; k < ordered.length; k++) {
      const term = ordered[k] as string;
      const needle = m.name ? (lowered[k] as string) : term;
      if (needle.length !== term.length || needle === "") continue;
      const h = hits.get(term) as Hits;
      let at = 0;
      for (;;) {
        const i = findWord(hay, needle, at);
        if (i < 0) break;
        at = i + 1;
        if (cov[i]) {
          h.shielded += 1;
          continue;
        }
        cov.fill(1, i, i + needle.length);
        h.own += 1;
        h.first ??= m.block;
      }
    }
  }
  return hits;
}
