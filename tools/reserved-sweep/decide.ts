// SPDX-License-Identifier: Apache-2.0
import type { ReservedTerm } from "../reserved.ts";
import type { SweepBlock } from "./corpus.ts";
import { entryInfo, heritagePath } from "./entries.ts";
import { matchTerms } from "./match.ts";
import { selectMechanics } from "./mechanics.ts";
import { derivePhrases, TYPE_SUFFIX } from "./phrases.ts";
import { containsWord, findWord, fold, titleCase } from "./text.ts";

export type Change =
  | { op: "+"; term: string; value: boolean; at: SweepBlock }
  | { op: "-"; term: string; why: "redundant" | "no hit" }
  | { op: "~"; term: string; from: boolean; to: boolean; at?: SweepBlock }
  | { op: "?"; term: string; at: SweepBlock };

const LORE = /([A-Z][\p{L}'-]*(?: [A-Z][\p{L}'-]*)*) Lore\b/gu;
const words = (s: string): string[] => s.split(/\s+/).filter((w) => w !== "");
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Spans `[start, end)` of every whole-word occurrence of `needle` in `hay`. */
function spans(hay: string, needle: string): [number, number][] {
  const out: [number, number][] = [];
  let at = 0;
  for (;;) {
    const i = findWord(hay, needle, at);
    if (i < 0) return out;
    out.push([i, i + needle.length]);
    at = i + 1;
  }
}

/** True when `inside` holds a false term with an occurrence in `phrase` that no true term in `inside` spans. */
function uncovered(
  phrase: string,
  inside: string[],
  value: (t: string) => boolean,
): boolean {
  const trueSpans = inside.filter(value).flatMap((u) => spans(phrase, u));
  return inside
    .filter((u) => !value(u))
    .some((u) =>
      spans(phrase, u).some(
        ([i, j]) => !trueSpans.some(([a, b]) => a <= i && j <= b),
      ),
    );
}

/** Restores the casing of listed terms in `form` (case-insensitive whole-word occurrences). */
function restoreListed(form: string, listed: string[]): string {
  let out = form;
  for (const t of [...listed].sort((a, b) => b.length - a.length)) {
    const lt = t.toLowerCase();
    if (lt.length !== t.length || out.toLowerCase().length !== out.length)
      continue;
    for (const [i, j] of spans(out.toLowerCase(), lt))
      out = out.slice(0, i) + t + out.slice(j);
  }
  return out;
}

/** Running-text casing of a heading: every word lowercase except the words of listed terms. */
function runningForm(form: string, listed: string[]): string {
  const low = form.toLowerCase();
  return low.length === form.length ? restoreListed(low, listed) : low;
}

export function decide(
  list: ReservedTerm[],
  blocks: SweepBlock[],
): { entries: ReservedTerm[]; changes: Change[] } {
  const info = entryInfo(blocks);
  const mech = selectMechanics(blocks, info);
  const listedTerms = list.map((e) => e.term);
  const byTerm = new Map(list.map((e) => [e.term, e]));
  const plain = mech.filter((m) => !m.name);

  // Decided values for a set of entries forced true: pins keep their value, hits and forcing make a term true, and
  // a multi-word term with a true casing twin is true.
  const evaluate = (forced: Map<string, SweepBlock>, shields: string[]) => {
    const derived = derivePhrases(mech, listedTerms);
    const all = [
      ...new Set([...listedTerms, ...derived, ...forced.keys(), ...shields]),
    ];
    const hits = matchTerms(mech, all);
    const own = (t: string): number => hits.get(t)?.own ?? 0;
    const shieldOnly = new Set(
      shields.filter(
        (t) => !byTerm.has(t) && !derived.includes(t) && !forced.has(t),
      ),
    );
    const base = (t: string): boolean => {
      const pin = byTerm.get(t);
      if (pin?.pinned !== undefined) return pin.allowAsName;
      return !shieldOnly.has(t) && (forced.has(t) || own(t) > 0);
    };
    const twin = new Map<string, string>();
    for (const t of all)
      if (t.includes(" ") && base(t) && !twin.has(t.toLowerCase()))
        twin.set(t.toLowerCase(), t);
    const value = (t: string): boolean => {
      const pin = byTerm.get(t);
      return pin?.pinned !== undefined
        ? pin.allowAsName
        : base(t) || (t.includes(" ") && twin.has(t.toLowerCase()));
    };
    return { derived, all, hits, own, twin, value };
  };

  // Entries decided true regardless of hits: granted Lore and all-caps heritage names.
  const forced = new Map<string, SweepBlock>();
  const grantedLore = new Set<string>();
  const otherLore = new Map<string, SweepBlock>();
  for (const m of plain) {
    const granting = info.get(m.block.entry)?.grantsLore === true;
    for (const x of m.text.matchAll(LORE)) {
      const phrase = `${x[1]} Lore`;
      if (granting) {
        grantedLore.add(phrase);
        if (
          listedTerms.some((t) => containsWord(x[1] as string, t)) &&
          !forced.has(phrase)
        )
          forced.set(phrase, m.block);
      } else if (!otherLore.has(phrase)) otherLore.set(phrase, m.block);
    }
  }
  // Heritage names are judged on the decided values of everything else.
  const shields = [...otherLore.keys()];
  const first = evaluate(forced, shields);
  const plainText = plain.map((m) => m.text).join("\n");
  const trueForms = new Set(
    listedTerms.filter(first.value).map((t) => t.toLowerCase()),
  );
  for (const b of blocks) {
    if (b.kind !== "heading" || !heritagePath(b.entry)) continue;
    const raw = b.text.trim();
    if (!/\p{L}/u.test(raw) || raw !== raw.toUpperCase()) continue;
    const form = restoreListed(
      titleCase(fold(raw)).replace(TYPE_SUFFIX, "").trim(),
      listedTerms,
    );
    if (words(form).length < 2 || containsWord(plainText, form)) continue;
    const lf = form.toLowerCase();
    const hasFalse = listedTerms.some(
      (t) => !first.value(t) && containsWord(lf, t.toLowerCase()),
    );
    if (!hasFalse || trueForms.has(lf)) continue;
    for (const f of [form, runningForm(form, listedTerms)])
      if (!byTerm.has(f) && !forced.has(f)) forced.set(f, b);
  }

  const { derived, hits, own, twin, value } = evaluate(forced, shields);
  const noHit = new Set(derivePhrases(mech, listedTerms, { keepListed: true }));

  // Listed terms contained in a phrase decide whether the phrase adds anything beyond them.
  const redundant = (t: string, v: boolean): boolean => {
    if (!t.includes(" ")) return false;
    const inside = listedTerms.filter((u) => u !== t && containsWord(t, u));
    if (v) return inside.length > 0 && inside.every(value);
    return uncovered(t, inside, value);
  };

  const entries: ReservedTerm[] = [];
  const changes: Change[] = [];
  for (const e of list) {
    if (e.pinned !== undefined) {
      entries.push(e);
      continue;
    }
    const v = value(e.term);
    if (redundant(e.term, v)) {
      changes.push({ op: "-", term: e.term, why: "redundant" });
    } else if (
      own(e.term) === 0 &&
      !v &&
      noHit.has(e.term) &&
      listedTerms.some((u) => u !== e.term && containsWord(e.term, u))
    ) {
      changes.push({ op: "-", term: e.term, why: "no hit" });
    } else {
      entries.push({ term: e.term, allowAsName: v });
      if (v !== e.allowAsName) {
        const at = v
          ? (hits.get(e.term)?.first ??
            forced.get(e.term) ??
            hits.get(twin.get(e.term.toLowerCase()) ?? "")?.first)
          : undefined;
        changes.push({
          op: "~",
          term: e.term,
          from: e.allowAsName,
          to: v,
          ...(at ? { at } : {}),
        });
      }
    }
  }
  const added = new Set<string>();
  const add = (t: string, at: SweepBlock): void => {
    if (byTerm.has(t) || added.has(t) || redundant(t, true)) return;
    added.add(t);
    entries.push({ term: t, allowAsName: true });
    changes.push({ op: "+", term: t, value: true, at });
  };
  for (const t of [...derived, ...forced.keys()].sort(cmp)) {
    const at = hits.get(t)?.first ?? forced.get(t);
    if (at && (own(t) > 0 || forced.has(t))) add(t, at);
  }

  // `X Lore` without a granting entry matters only when X holds a false term that no true term covers.
  for (const [phrase, at] of [...otherLore].sort(([a], [b]) => cmp(a, b))) {
    if (byTerm.has(phrase) || grantedLore.has(phrase) || forced.has(phrase))
      continue;
    const x = phrase.slice(0, -" Lore".length);
    const inside = listedTerms.filter((u) => containsWord(x, u));
    if (uncovered(x, inside, value))
      changes.push({ op: "?", term: phrase, at });
  }
  return { entries, changes };
}
