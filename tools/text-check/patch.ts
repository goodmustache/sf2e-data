// SPDX-License-Identifier: Apache-2.0
// Compares the text of an entity that an errata changes with its book and the errata (DATA-047, DATA-054).
import type { CorpusEntry } from "../corpus-text.ts";
import {
  candidatesOf,
  canStartOn,
  type Changed,
  checkEntity,
  type Entity,
  type EntityReport,
  fieldsFor,
  isIn,
  isMismatch,
  LABELS,
  type Mismatch,
  locate,
  nameKey,
  type Near,
  type StoredBlock,
  textOf,
  straight,
  type Token,
  type Unit,
  type Use,
} from "./compare.ts";

/** The words of a text without case and punctuation. The sign of a number is part of it. */
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[−–]/g, "-")
    .match(/(?<![\p{L}\p{N}])[+-]\d+|[\p{L}\p{N}]+/gu) ?? [];

/** The pages that a text refers to, as in `page 3`, `pages 36-38` and `pages 4, 6 and 9`. */
function pagesIn(text: string): number[] {
  const lists = text.matchAll(
    /\b(?:pages?|pp?\.) (\d+(?:(?:\s*[-–,]\s*|,? and |,? or )\d+)*)/gi,
  );
  return [...lists].flatMap(([, list = ""]) =>
    [...list.matchAll(/(\d+)(?:\s*[-–]\s*(\d+))?/g)].flatMap(
      ([, from, to = from]) =>
        Array.from(
          { length: Number(to) - Number(from) + 1 },
          (_, i) => Number(from) + i,
        ),
    ),
  );
}

const textsOf = (entry: CorpusEntry): string[] =>
  entry.blocks.flatMap((b) => [b.text ?? "", ...(b.cells ?? []).flat()]);

const blockText = (entry: CorpusEntry): string => textsOf(entry).join(" ");

/** Whether a text has the name of the entity, which may be in the possessive, or have one itself. */
function names(text: string, { name }: Entity): boolean {
  const key = ` ${wordsOf(nameKey(name)).join(" ")} `;
  return [text, text.replace(/['’]s\b/g, " s")].some((t) =>
    ` ${wordsOf(t).join(" ")} `.includes(key),
  );
}

/** The entries of an errata's document that name the entity or refer to a page of one of its candidates. */
function itemsOf(
  entity: Entity,
  candidates: CorpusEntry[],
  errata: CorpusEntry[],
): CorpusEntry[] {
  const units = candidates.flatMap((c) => textOf(c).units);
  return errata.filter((item) => {
    const text = blockText(item);
    return (
      names(text, entity) ||
      pagesIn(text).some((page) => units.some(canStartOn(String(page))))
    );
  });
}

/** The place from which an item moves sentences, as in `the sentence at the top of page 12`. */
const PLACE = /\bsentence(s?) at the (top|bottom) of page (\d+)/gi;

/** The id of the entry that prints the block at the end of its page that `items` name, as its first or last sentences. */
function movedFrom(
  { page }: StoredBlock,
  tokens: Token[],
  entries: CorpusEntry[],
  items: string[],
): string | undefined {
  const printed = entries.flatMap((entry) =>
    textOf(entry).units.flatMap((unit, at) =>
      !unit.silent &&
      !unit.row &&
      unit.note === undefined &&
      String(unit.page) === page
        ? [{ entry, at }]
        : [],
    ),
  );
  const isAt = (edge: typeof printed): boolean => {
    const { entry } = edge[0]!;
    const found = locate(tokens, textOf(entry).units, page);
    return (
      typeof found !== "string" &&
      edge.every((of, i) => of.entry === entry && of.at === found.flat()[i])
    );
  };
  for (const [, plural, end, on] of items.flatMap((item) => [
    ...item.matchAll(PLACE),
  ])) {
    const { length } = tokens;
    if (on !== page || printed.length < length || (!plural && length > 1))
      continue;
    const edge =
      end!.toLowerCase() === "top"
        ? printed.slice(0, length)
        : printed.slice(-length);
    if (isAt(edge)) return edge[0]!.entry.id;
  }
  return undefined;
}

/** The label of a heightened line, in any form that an errata gives its first word. */
const HEIGHTENED = /\bheighten(?:s|ed)? (?=\((?:\+\d+|\d+(?:st|nd|rd|th))\))/gi;

interface Edits {
  distance: number;
  adds: string[];
  drops: string[];
}

/** The words that the fewest edits add to `from` and drop from it to make `to`. */
function editsOf(from: string[], to: string[]): Edits {
  // least[i][j]: the fewest edits that make the words of `to` from `j` on out of those of `from` from `i` on.
  const least = Array.from({ length: from.length + 1 }, (_, i) =>
    Array.from({ length: to.length + 1 }, (_, j) =>
      i === from.length ? to.length - j : from.length - i,
    ),
  );
  const at = (i: number, j: number): number => least[i]![j]!;
  for (let i = from.length - 1; i >= 0; i--)
    for (let j = to.length - 1; j >= 0; j--)
      least[i]![j] =
        from[i] === to[j]
          ? at(i + 1, j + 1)
          : 1 + Math.min(at(i + 1, j + 1), at(i + 1, j), at(i, j + 1));
  const adds: string[] = [];
  const drops: string[] = [];
  let [i, j] = [0, 0];
  while (i < from.length || j < to.length) {
    if (i < from.length && j < to.length && from[i] === to[j]) {
      i++;
      j++;
      continue;
    }
    const isDrop = i < from.length && at(i, j) === 1 + at(i + 1, j);
    const isAdd = j < to.length && at(i, j) === 1 + at(i, j + 1);
    if (!isAdd || isDrop) drops.push(from[i++]!);
    if (!isDrop) adds.push(to[j++]!);
  }
  return { distance: at(0, 0), adds, drops };
}

/** The edits that make `to` out of a text of the book, and how many words that text has. */
interface Edited extends Edits {
  from: string;
  words: number;
}

function editedFrom(from: string, to: string): Edited {
  const words = wordsOf(from);
  return { from, words: words.length, ...editsOf(words, wordsOf(to)) };
}

/** The least share of words in common with which a new sentence can stand for an old one. */
const LIKE = 0.4;

/** The words that two texts share, twice, as a part of the words of both. */
const shareOf = ({ words, adds, drops }: Edited): number => {
  const shared = 2 * (words - drops.length);
  return shared / (shared + adds.length + drops.length);
};

/** Each text of the entry that `token` can be, with the index of its unit. A sentence that the corpus cuts is also whole. */
const textsFor = (token: Token, units: Unit[]) =>
  units.flatMap((unit, at) => {
    if (unit.silent || unit.row?.length !== token.row?.length) return [];
    const text = unit.forms.at(-1)!;
    const rest = unit.cut ? units[at + 1] : undefined;
    return [
      { at, length: 1, text },
      ...(rest ? [{ at, length: 2, text: `${text} ${rest.forms[0]}` }] : []),
    ];
  });

/** What stands before a sentence: the start of a block, the end of another sentence, a colon, a dash, an opening quote or a bracket. */
const BEFORE = /(?:^|\n|[.!?:]["')\]]*\s|["([]|[—–•]\s?)$/;
/** What stands after a sentence with its end mark. */
const AFTER = /^(?:["')\]\s]|$)/;
/** What stands after a sentence without its end mark. */
const LINE_END = /^(?:[.!?](?:["')\]\s]|$)|["\n]|$)/;

/** What stands after a labelled field without its end mark: another field can follow it. */
const FIELD_END = /^(?:[.!?](?:["')\]\s]|$)|[;"\n]|$)/;

/** Whether `item`, a block a line, has `text` from its start to its end, where `after` or the text's own end mark ends it; its `label` can stand before it. */
function hasWhole(
  item: string,
  text: string,
  after = /^(?:["\n]|$)/,
  label?: string,
): boolean {
  const end = /[.!?:]["')\]]*$/.test(text) ? AFTER : after;
  // A page or a column can end inside the sentence.
  const flat = item.replace(/\n/g, " ");
  for (let at = flat.indexOf(text); at >= 0; at = flat.indexOf(text, at + 1))
    if (
      (BEFORE.test(item.slice(0, at)) ||
        (label && flat.slice(0, at).endsWith(`${label} `))) &&
      end.test(item.slice(at + text.length))
    )
      return true;
  return false;
}

/**
 * Compares the text of `entity`, as an errata leaves it, with `entries`, the entries of its book, and `errata`, the
 * entries of the errata's document. A sentence that differs only by what the errata says is changed, not wrong.
 */
export function checkPatched(
  entity: Entity,
  entries: CorpusEntry[],
  errata: CorpusEntry[],
): EntityReport {
  const inBlocks = itemsOf(entity, candidatesOf(entity, entries), errata).map(
    (item) =>
      textsOf(item)
        .map((text) => straight(text).replace(/\s+/g, " ").trim())
        .filter((text) => text !== "")
        .join("\n"),
  );
  const items = inBlocks.map((item) => item.replace(/\n/g, " "));
  const naming = items.filter((item) => names(item, entity));
  const known = new Set(items.flatMap(wordsOf));
  const labelled = items.map((item) => item.replace(HEIGHTENED, "Heightened "));
  /** Whether an item has the heightened line `to` whole, apart from the form of its label's word. */
  const isHeightened = (to: string): boolean => {
    if (!/^Heightened \(/.test(to)) return false;
    const line = to.replace(/[.!?]$/, "");
    return labelled.some((item) =>
      item
        .split(line)
        .slice(1)
        .some((rest) => LINE_END.test(rest)),
    );
  };
  /** Whether an item has the sentence whole. */
  const isQuoted = (to: string): boolean =>
    inBlocks.some((item) => hasWhole(item, to)) || isHeightened(to);

  const isFromErrata = (
    to: string,
    { adds, drops }: Edits,
    quoted = isQuoted(to),
  ): boolean => {
    const words = adds.length > 0 ? adds : drops;
    // Without another word, only case or punctuation differs.
    return quoted || (words.length > 0 && words.every((w) => known.has(w)));
  };

  /** Whether an item has the sentence whole, apart from its end mark. */
  const isWhole = (to: string): boolean => {
    const text = to.replace(/[.!?]$/, "");
    return inBlocks.some((item) => hasWhole(item, text, LINE_END));
  };
  /** The mark of a changed text that no item has whole, which a person reads first. */
  const markOf = (isIn: boolean): Pick<Changed, "unquoted"> =>
    isIn ? {} : { unquoted: true };
  const marked = (to: string): Pick<Changed, "unquoted"> =>
    markOf(isQuoted(to) || isWhole(to));

  /** Whether an errata adds the sentence `to`: an item has it whole, and none quotes the ones that it is closest to. */
  const isAdded = (to: string, closest: string[]): boolean =>
    isWhole(to) &&
    !items.some((item) => closest.some((text) => item.includes(text)));

  const isLost = (word: string): boolean => !known.has(word);

  const inField = (
    block: StoredBlock,
    to: string,
    candidates: CorpusEntry[],
  ): Use | Mismatch => {
    const { path, page } = block;
    const printed = fieldsFor(block, candidates);
    // A field that the errata adds has no line, so it is on a page of the entry.
    const lines =
      printed.length > 0
        ? printed
        : candidates.flatMap((entry) =>
            textOf(entry).units.map((u) => ({
              ...u,
              entry,
              units: [],
              value: undefined,
            })),
          );
    const hasField = (text: string): boolean =>
      inBlocks.some((item) =>
        hasWhole(item, text, FIELD_END, LABELS[block.field]),
      );
    const quoted = hasField(to);
    const fitting = lines
      .map((line) => ({ line, edited: editedFrom(line.value ?? "", to) }))
      .filter(({ edited }) => isFromErrata(to, edited, quoted));
    if (fitting.length === 0)
      return { path, page, reason: "not in the errata", texts: [to] };
    const [found] = fitting
      .filter(({ line }) => canStartOn(page)(line))
      .sort((a, b) => a.edited.distance - b.edited.distance);
    if (!found) return { path, page, reason: "wrong page", texts: [to] };
    const { from, adds, drops } = found.edited;
    return {
      entry: found.line.entry,
      units: found.line.units,
      changed: [
        {
          path,
          from,
          to,
          adds,
          drops,
          lost: drops.filter(isLost),
          ...markOf(quoted || hasField(to.replace(/[.!?]$/, ""))),
        },
      ],
    };
  };

  /** The token with the texts that the errata can have changed into it: of the closest ones, those it says so of. */
  const changedIn = (
    path: string,
    token: Token,
    units: Unit[],
    stored: Token[],
  ): { token: Token; added?: Changed } | undefined => {
    const to = token.text;
    const texts = textsFor(token, units).map((t) => ({
      ...t,
      edited: editedFrom(t.text, to),
    }));
    const least = Math.min(...texts.map((t) => t.edited.distance));
    const nearest = texts.filter((t) => t.edited.distance === least);
    const isStored = ({ at }: { at: number }): boolean =>
      stored.some((other) => isIn(other, [units[at]!]));
    /** The sentence as a new one, with the old one that the block keeps beside it. */
    const asNew = (adds: string[]): Changed => {
      const most = Math.max(LIKE, ...texts.map((t) => shareOf(t.edited)));
      const old = texts.find((t) => shareOf(t.edited) === most && isStored(t));
      return {
        path,
        from: "",
        to,
        adds,
        drops: [],
        lost: [],
        ...marked(to),
        ...(old && { beside: old.text }),
      };
    };
    if (
      !token.row &&
      // The book's sentence can't have become this one when the block still has it.
      nearest.every(isStored) &&
      isAdded(
        to,
        nearest.map((t) => t.text),
      )
    ) {
      const adds = nearest[0]?.edited.adds ?? [];
      return {
        token: { ...token, near: new Map() },
        added: asNew(adds.length > 0 ? adds : wordsOf(to)),
      };
    }
    const closest = nearest.filter(({ edited }) => isFromErrata(to, edited));
    const near = new Map<number, Near>();
    for (const { at, length, edited } of closest) {
      const { from, words, adds, drops } = edited;
      const kept = words - drops.length;
      // A sentence that shares few words with its closest one is new, and doesn't stand for it.
      if (!token.row && kept < drops.length && adds.length >= kept) continue;
      const lost = drops.filter(isLost);
      const change = { path, from, to, adds, drops, lost, ...marked(to) };
      near.set(at, { length, kept, words, change });
    }
    if (near.size > 0) return { token: { ...token, near } };
    const adds =
      closest[0]?.edited.adds ?? (texts.length === 0 ? wordsOf(to) : []);
    if (token.row || adds.length === 0 || (!isQuoted(to) && adds.some(isLost)))
      return undefined;
    return { token: { ...token, near }, added: asNew(adds) };
  };

  const inUnits = (
    { path, page }: StoredBlock,
    tokens: Token[],
    units: Unit[],
  ): Pick<Use, "units" | "changed"> | Mismatch => {
    const all = tokens.map((token) => ({
      text: token.text,
      as: isIn(token, units)
        ? { token }
        : changedIn(path, token, units, tokens),
    }));
    const wrong = all.filter(({ as }) => !as).map(({ text }) => text);
    if (wrong.length > 0)
      return { path, page, reason: "not in the errata", texts: wrong };
    const known = all.map(({ as }) => as!);
    const at = locate(
      known.map((k) => k.token),
      units,
      page,
    );
    if (typeof at === "string")
      return { path, page, reason: at, texts: tokens.map((t) => t.text) };
    const changed = known.flatMap(({ token, added }, k) => {
      const change = added ?? token.near?.get(at[k]![0]!)?.change;
      return change ? [change] : [];
    });
    return { units: at.flat(), changed };
  };

  return checkEntity(entity, entries, {
    own: (block, tokens, candidates, mismatch) => {
      if (items.length === 0 || candidates.length === 0) return mismatch;
      if (LABELS[block.field])
        return inField(block, tokens.map((t) => t.text).join(" "), candidates);
      const found = candidates.map((entry) => {
        const at = inUnits(block, tokens, textOf(entry).units);
        return "reason" in at ? at : { entry, ...at };
      });
      const [use] = found
        .filter((f): f is Use => !isMismatch(f))
        .sort((a, b) => a.changed.length - b.changed.length);
      const [wrong] = found
        .filter(isMismatch)
        .sort((a, b) => a.texts.length - b.texts.length);
      return use ?? wrong!;
    },
    other: (block, tokens, units) => {
      if (items.length === 0 || LABELS[block.field]) return undefined;
      const at = inUnits(block, tokens, units);
      // A new sentence fits any entry, and only one that is as printed shows that the block is of this one.
      return "reason" in at ||
        at.changed.some(({ from }) => from === "") ||
        at.changed.length === tokens.length
        ? undefined
        : at.changed;
    },
    movedFrom: (block, tokens) =>
      LABELS[block.field]
        ? undefined
        : movedFrom(block, tokens, entries, naming),
  });
}
