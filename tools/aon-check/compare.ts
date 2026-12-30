// SPDX-License-Identifier: Apache-2.0
// Matches an entry's blocks with a page's segments (AON-007, AON-009, AON-014) and adds the results of its rows (AON-012).
import { escapeRegExp } from "../../scripts/cli.mjs";
import type { Block } from "../extract/types.ts";
import { compareRows, namesGrade } from "./cells.ts";
import type { RowPart } from "./cells.ts";
import { equalParts, pageRefs } from "./crossref.ts";
import type { RefContext } from "./crossref.ts";
import type { Located } from "./locate.ts";
import {
  normalizeLabel,
  normalizeText,
  sameHeading,
  sameTraits,
} from "./normalize.ts";
import { GRADES, meaningOf } from "./rows.ts";
import { sameTable } from "./tables.ts";
import { SORTABLE_LABELS, UNCLEAR_TABLE } from "./types.ts";
import type {
  BlockResult,
  BookBlock,
  BookItem,
  FilledPage,
  Heading,
  ItemResult,
  Mark,
  Segment,
} from "./types.ts";

/** The group of the blocks and segments that stand under no grade. */
const COMMON = "";
/** The group of segments that no block may match. */
const OUTSIDE = "outside";
/** Bounds the search for one block from one starting place; the matches found within it still count. */
const MAX_STEPS = 2000;
/** Labels of an activation. On equipment they limit what the item does, so its blocks should have them. */
const ACTIVATION_LABELS: ReadonlySet<string> = new Set([
  "duration",
  "frequency",
  "requirements",
  "targets",
  "trigger",
]);

interface Part {
  segment: Segment;
  group: string;
  compact: string;
  /** No take and no run of fields holds parts of two stretches. */ stretch: number;
  /** Address of the action's page that the part is from. */ url?: string;
  /** The part stands under a heading that is neither the entry's nor a grade's. */ elsewhere: boolean;
}
interface Unit {
  /** A block, after the bullet-only blocks that belong to it. */ blocks: BookBlock[];
  kind: "heading" | "traits" | "table" | "text";
  text: string;
  group: string;
  compact: string;
  /** Length of `compact` before the first page reference; unset without one. */ refAt?: number;
  /** Length of `compact` without its page references. */ least?: number;
  /** The text without its page references. */ cut?: string;
  /** The printed name differs from the page's heading, so the block can't match. */ blocked?: boolean;
  note?: string;
}
/** A place among the parts. `left` holds the unused fields of a run entered at its start. */
interface Place {
  at: number;
  left?: number[];
}
interface Take {
  parts: number[];
  next: Place;
  refs: string[];
  note?: string;
}
type Accept = (part: number) => boolean;
interface Page {
  parts: Part[];
  /** Last field of each run that may be sorted, by its first field. */ runs: Map<
    number,
    number
  >;
  heading: Heading;
  /** The part of `heading`. */ headingAt: number;
  /** The names of the grades that have a heading. */ grades: string[];
}

/** Letters and digits only: a quick test before the exact comparison. */
const compact = (text: string): string =>
  normalizeText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const isBare = (h: Heading): boolean =>
  h.level === undefined &&
  h.type === undefined &&
  h.actions === "" &&
  !h.rest?.trim();

/** The heading of a nested action, which the book prints at the start of a paragraph. */
const isActivation = (h: Heading): boolean =>
  h.level === undefined &&
  h.type === undefined &&
  (h.actions !== "" || /^activate\b/i.test(h.name));

const sameName = (a: Heading, b: Heading): boolean =>
  normalizeLabel(a.name) === normalizeLabel(b.name);

const partText = ({ text, field }: Segment): string =>
  field === undefined ? text : `${field.label} ${field.value}`;

const headingText = (h: Heading): string =>
  [h.name, h.actions && `[${h.actions}]`, h.type, h.level, h.rest]
    .filter(Boolean)
    .join(" ");

const isBulletOnly = (text: string): boolean =>
  text.trim() !== "" &&
  !/[\p{L}\p{N}]/u.test(text) &&
  normalizeText(`${text.trim()} x`) === "x";

/** Kinds of blocks that print a paragraph. */
const PLAIN: ReadonlySet<Block["kind"]> = new Set([
  "rules",
  "flavor",
  "sidebar",
]);

const isTextKind = ({ kind }: Segment): boolean =>
  kind === "ability" ||
  kind === "field" ||
  kind === "paragraph" ||
  kind === "list-item";

/** The type of a "Type …; Level …; Price …" line. */
function gradeOf(text: string): string | undefined {
  const fields = normalizeText(text).split(/[;,]\s*/);
  if (!fields.some((f) => /^level \D?\d/i.test(f))) return undefined;
  return fields.map((f) => /^type (\S.*)$/i.exec(f)?.[1]).find(Boolean);
}

/** Names the grades of one side; a repeated name gets another group. */
function grouper(): (grade: string) => string {
  const seen = new Map<string, number>();
  return (grade) => {
    const label = normalizeLabel(grade);
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return `grade ${count} ${label}`;
  };
}

/** The group of what stands under another heading after `group`. */
const closed = (group: string): string =>
  group === COMMON || group.endsWith("/after") ? group : `${group}/after`;

function kindOf({ block, heading, traits }: BookBlock): Unit["kind"] {
  if (heading !== undefined || block.kind === "heading") return "heading";
  if (traits !== undefined || block.kind === "trait-line") return "traits";
  return block.cells === undefined ? "text" : "table";
}

function unitsOf(item: BookItem, page: Heading, graded: boolean): Unit[] {
  const units: Unit[] = [];
  const open = grouper();
  let group = COMMON;
  let bullets: BookBlock[] = [];
  item.blocks.forEach((bb, i) => {
    const kind = kindOf(bb);
    const next = item.blocks[i + 1];
    if (
      isBulletOnly(bb.text) &&
      next !== undefined &&
      kindOf(next) === "text"
    ) {
      bullets.push(bb);
      return;
    }
    if (graded) {
      const grade = kind === "text" ? gradeOf(bb.text) : undefined;
      if (grade !== undefined) group = open(grade);
      else if (kind === "heading") group = closed(group);
    }
    const cells = bb.block.cells ?? [];
    const text = bb.text || cells.map((row) => row.join(" | ")).join("\n");
    units.push({
      blocks: [...bullets, bb],
      kind,
      text,
      group,
      compact: compact(text),
    });
    bullets = [];
  });
  if (item.byBlock && units[0]?.kind === "text") splitName(units[0], page);
  return units;
}

/** Compares the "Name:" of a run-in paragraph with the page's heading and leaves the rest as the text. */
function splitName(unit: Unit, page: Heading): void {
  const colon = unit.text.indexOf(":");
  const printed = normalizeText(unit.text.slice(0, Math.max(colon, 0)));
  const icon = printed.indexOf("[");
  const name = icon < 0 ? printed : printed.slice(0, icon);
  const actions = icon < 0 ? "" : printed.slice(icon).replace(/[[\]]/g, "");
  const { equal } = sameHeading(
    { name: name.trim(), actions: actions.trim(), depth: page.depth },
    { name: page.name, actions: page.actions, depth: page.depth },
  );
  // No note covers the rest of a heading, such as a rarity.
  if (!equal || page.rest?.trim()) {
    unit.blocked = true;
    return;
  }
  if (!isBare({ ...page, actions: "" }))
    unit.note = `the page's heading adds ${headingText({ ...page, name: "", actions: "" })}`;
  unit.text = unit.text.slice(colon + 1).trim();
  unit.compact = compact(unit.text);
}

/** A grade's heading as the fields that the book prints; undefined when they would lose a part of it. */
function gradeFields(
  { heading: h, grade }: Segment,
  page: Heading,
  types: Map<string, string>,
): Segment[] | undefined {
  if (h?.level === undefined || grade === undefined) return undefined;
  const label = normalizeLabel(grade);
  if (
    !sameName(h, page) &&
    !sameName(h, { ...page, name: `${page.name} (${grade})` })
  )
    return undefined;
  if (normalizeLabel(h.type ?? "") !== normalizeLabel(page.type ?? ""))
    return undefined;
  if (h.actions !== "" || h.rest?.trim()) return undefined;
  const field = (name: string, value: string): Segment => ({
    kind: "field",
    text: `${name} ${value}`,
    field: { label: name, value },
  });
  // Case is ignored in a heading but not in a field's value, so the value takes the book's case.
  return [
    field("Type", types.get(label) ?? grade.toLowerCase()),
    field("Level", h.level),
  ];
}

/** What the headings so far say about the text that follows on one page. */
interface Under {
  group: string;
  /** The grade's heading can't be compared, so nothing shows which grade the text belongs to. */ unclear: boolean;
  /** For a block id, a heading other than the entry's. */ outside: boolean;
  elsewhere: boolean;
  /** The number of the printed heading. */ section: number;
  /** The grades below repeat the type of the last heading that has one. */ typed: Heading;
}

function pageOf(item: BookItem, located: Located): Page {
  const { heading } = located;
  const segments = [...located.segments];
  const own = segments.find((s) => s.kind === "heading")?.heading;
  if (own === undefined || headingText(own) !== headingText(heading))
    segments.unshift({
      kind: "heading",
      text: headingText(heading),
      heading,
    });

  const types = new Map<string, string>();
  for (const { text } of item.blocks) {
    const type = gradeOf(text);
    if (type !== undefined) types.set(normalizeLabel(type), type);
  }
  const parts: Part[] = [];
  /** For each part, the number of the printed heading that it stands under. */
  const sections: number[] = [];
  const open = grouper();
  let printed = 0;
  const states = new Map<FilledPage | undefined, Under>([
    [
      undefined,
      {
        group: COMMON,
        unclear: false,
        outside: false,
        elsewhere: false,
        section: printed,
        typed: heading,
      },
    ],
  ]);
  /** A filled page starts with what holds at its placeholder, and its headings change nothing for the text after it. */
  const stateOf = (from: FilledPage | undefined): Under => {
    const known = states.get(from);
    if (known !== undefined) return known;
    const state = { ...stateOf(from?.outer) };
    states.set(from, state);
    return state;
  };
  for (const segment of segments) {
    const { page, stretch = 0, grade } = segment;
    const under = stateOf(page);
    let shown = [segment];
    if (grade !== undefined) {
      under.section = ++printed;
      under.group = open(grade);
      under.elsewhere = false;
      const fields = gradeFields(segment, under.typed, types);
      under.unclear = fields === undefined;
      shown = fields ?? shown;
    }
    const h = segment.kind === "heading" ? segment.heading : undefined;
    if (grade === undefined && h !== undefined && !isActivation(h)) {
      const isOwn = sameName(h, heading);
      under.section = ++printed;
      under.group = closed(under.group);
      under.unclear = false;
      under.elsewhere = !isOwn;
      under.outside = item.byBlock && !isOwn;
      if (h.type !== undefined && isOwn) under.typed = h;
    }
    for (const s of shown) {
      parts.push({
        segment: s,
        group: under.outside || under.unclear ? OUTSIDE : under.group,
        compact: compact(partText(s)),
        stretch,
        url: page?.url.href,
        elsewhere: under.elsewhere,
      });
      sections.push(under.section);
    }
  }
  // Of headings printed right after each other, the first that says more than the name.
  const first = parts.findIndex(({ segment }) => segment.kind === "heading");
  let headingAt = first;
  for (let i = first; ; i++) {
    const h = parts[i]?.segment.heading;
    if (h === undefined || !sameName(h, heading)) break;
    if (parts[i]!.stretch !== parts[first]!.stretch) break;
    if (isBare(h)) continue;
    headingAt = i;
    break;
  }
  return {
    parts,
    runs: sortableRuns(parts, sections),
    heading: parts[headingAt]?.segment.heading ?? heading,
    headingAt,
    grades: segments.flatMap(({ grade }) =>
      grade === undefined ? [] : [normalizeLabel(grade)],
    ),
  };
}

const SORTABLE = new Set(SORTABLE_LABELS.map((l) => l.toLowerCase()));

function sortableRuns(parts: Part[], sections: number[]): Map<number, number> {
  const labels = parts.map(({ segment }) =>
    segment.kind === "field" && segment.field !== undefined
      ? normalizeLabel(segment.field.label)
      : undefined,
  );
  const counts = new Map<string, number>();
  labels.forEach((label, i) => {
    const key = `${sections[i]} ${label}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  const sortable = (i: number): boolean => {
    const label = labels[i];
    return label !== undefined && SORTABLE.has(label);
  };
  const runs = new Map<number, number>();
  for (let start = 0; start < parts.length; start++) {
    if (!sortable(start)) continue;
    let end = start;
    while (
      sortable(end + 1) &&
      sections[end + 1] === sections[start] &&
      parts[end + 1]!.stretch === parts[start]!.stretch
    )
      end++;
    const run = labels.slice(start, end + 1);
    if (new Set(run).size === run.length) {
      // A label that stands elsewhere under the heading keeps its place, so it splits the run.
      let from = start;
      for (let i = start; i <= end + 1; i++) {
        if (i <= end && counts.get(`${sections[i]} ${labels[i]}`) === 1)
          continue;
        if (i - from > 1) runs.set(from, i - 1);
        from = i + 1;
      }
    }
    start = end;
  }
  return runs;
}

/** The parts that may come next, each with the place after it. */
function steps(page: Page, place: Place): { part: number; next: Place }[] {
  let { at, left } = place;
  if (left === undefined) {
    const last = page.runs.get(at);
    if (last === undefined)
      return at < page.parts.length ? [{ part: at, next: { at: at + 1 } }] : [];
    const first = at;
    left = Array.from({ length: last - first + 1 }, (_, i) => first + i);
    at = last + 1;
  }
  const open = left;
  return open.map((part) => {
    const rest = open.filter((p) => p !== part);
    return { part, next: rest.length === 0 ? { at } : { at, left: rest } };
  });
}

/** The first unused part when all before it are used; undefined inside a run used out of order. */
function resume({ at, left }: Place): number | undefined {
  if (left === undefined) return at;
  return left[0] === at - left.length ? left[0] : undefined;
}

const bookHeading = (bb: BookBlock): Heading =>
  bb.heading ?? { name: bb.text, actions: "", depth: 0 };

/** Every way in which `unit` equals whole neighbouring parts from `place` on. */
function takes(
  unit: Unit,
  page: Page,
  place: Place,
  context: RefContext,
  accept: Accept,
): Take[] {
  if (unit.blocked) return [];
  if (unit.kind === "text") return takeText(unit, page, place, context, accept);
  const { at, left } = place;
  const segment = page.parts[at]?.segment;
  if (left !== undefined || segment === undefined || !accept(at)) return [];
  const bb = unit.blocks.at(-1)!;
  const one = (note?: string): Take[] => [
    { parts: [at], next: { at: at + 1 }, refs: [], note },
  ];
  if (unit.kind === "heading") {
    if (segment.kind !== "heading" || segment.heading === undefined) return [];
    const { equal, note } = sameHeading(bookHeading(bb), segment.heading);
    return equal ? one(note) : [];
  }
  if (unit.kind === "traits") {
    if (segment.kind !== "traits" || bb.traits === undefined) return [];
    // Without known traits, two sets would be equal because both are empty.
    if (!segment.traits?.length) return [];
    return sameTraits(bb.traits, segment.traits).equal ? one() : [];
  }
  const found: Take[] = [];
  const rows: Segment[] = [];
  for (let i = at; accept(i); i++) {
    const part = page.parts[i];
    if (part?.segment.kind !== "table-row") break;
    if (part.stretch !== page.parts[at]!.stretch) break;
    rows.push(part.segment);
    if (sameTable(bb.block.cells!, rows))
      found.push({
        parts: rows.map((_, n) => at + n),
        next: { at: i + 1 },
        refs: [],
      });
  }
  return found;
}

/** A nested action's heading reads as the ability's name that the book prints. */
const asText = (segment: Segment): Segment =>
  segment.kind === "heading"
    ? { kind: "ability", text: segment.text }
    : segment;

const DEGREE_LABEL = /^(?:critical )?(?:success|failure)$/;

/** Where the first `count` letters and digits of `text` end. */
function endOf(text: string, count: number): number {
  let left = count;
  for (const { 0: c, index } of text.matchAll(/[\p{L}\p{N}]/gu)) {
    left -= c.length;
    if (left <= 0) return index + c.length;
  }
  return text.length;
}

const isLabelled = ({ field }: Segment): boolean =>
  field !== undefined && !DEGREE_LABEL.test(normalizeLabel(field.label));

/** The segments with the closing `.`, `;` and `,` of each labelled field as `book` prints them. They say nothing at the text's end or before the next label, but before other text they may be part of a sentence. An ellipsis is always compared. */
function closedAs(book: string, segments: Segment[]): Segment[] {
  let count = 0;
  return segments.map((segment, i) => {
    count += compact(partText(segment)).length;
    const next = segments[i + 1];
    if (
      !isLabelled(segment) ||
      (next !== undefined && !isLabelled(next)) ||
      compact(segment.field!.value) === ""
    )
      return segment;
    const text = normalizeText(segment.text);
    const marks = /[.;,]*$/.exec(text)![0].replace(/^(?:[.;,]*?\.{3})+/, "");
    const value = text.slice(0, text.length - marks.length);
    const tail = /[^\p{L}\p{N}]*$/u.exec(value)![0];
    const rest = book.slice(endOf(book, count));
    const printed = /^[.;,]*/.exec(rest.slice(tail.length))![0];
    return printed.includes("...")
      ? segment
      : { ...segment, text: value + printed };
  });
}

function takeText(
  unit: Unit,
  page: Page,
  from: Place,
  context: RefContext,
  accept: Accept,
): Take[] {
  const found: Take[] = [];
  const want = unit.compact;
  const exact = unit.refAt ?? want.length;
  const book = normalizeText(unit.text);
  /** As printed first; then with the book's closing marks, which stand elsewhere when the page lacks the references. */
  const compared = (segments: Segment[]): ReturnType<typeof equalParts> => {
    let result = equalParts(unit.text, segments, context);
    for (const text of [book, unit.cut])
      if (!result.equal && text !== undefined)
        result = equalParts(unit.text, closedAs(text, segments), context);
    return result;
  };
  const position = (part: number): number => {
    const at = want.indexOf(page.parts[part]!.compact);
    return at < 0 ? want.length : at;
  };
  let budget = MAX_STEPS;
  const walk = (place: Place, parts: number[], length: number): void => {
    const next = steps(page, place);
    // With a reference in the text the prefix test is weak, so the likeliest order goes first.
    if (next.length > 1 && unit.refAt !== undefined)
      next.sort((a, b) => position(a.part) - position(b.part));
    for (const step of next) {
      if (budget-- <= 0) return;
      const { segment, compact: piece, stretch } = page.parts[step.part]!;
      const first = page.parts[parts[0] ?? step.part]!;
      if (stretch !== first.stretch) continue;
      const opens =
        parts.length === 0 &&
        segment.kind === "heading" &&
        segment.heading !== undefined &&
        isActivation(segment.heading);
      if (!accept(step.part) || !(isTextKind(segment) || opens)) continue;
      const total = length + piece.length;
      if (total > want.length) continue;
      const sure = Math.max(0, exact - length);
      if (!want.startsWith(piece.slice(0, sure), length)) continue;
      const all = [...parts, step.part];
      if (total >= (unit.least ?? want.length)) {
        const { equal, refs } = compared(
          all.map((p) => asText(page.parts[p]!.segment)),
        );
        if (equal) found.push({ parts: all, next: step.next, refs });
      }
      walk(step.next, all, total);
    }
  };
  walk(from, [], 0);
  return found;
}

const BULLET = /^\s*[•●▪◦‣·]/;

/** Whether a block is plain text that may match together with its neighbours. */
const isJoinable = ({ kind, blocks, text, compact, blocked }: Unit): boolean =>
  kind === "text" &&
  blocks.length === 1 &&
  PLAIN.has(blocks[0]!.block.kind) &&
  compact !== "" &&
  !BULLET.test(text) &&
  !blocked;

/** The neighbouring blocks from `first` on that together print the text of one whole paragraph. */
function joined(
  units: Unit[],
  first: number,
  part: Part,
  context: RefContext,
): Unit[] {
  if (part.segment.kind !== "paragraph") return [];
  const run: Unit[] = [];
  let length = 0;
  while (length < part.compact.length) {
    const unit = units[first + run.length];
    if (unit === undefined || !isJoinable(unit)) return [];
    if (unit.group !== part.group) return [];
    if (!part.compact.startsWith(unit.compact, length)) return [];
    run.push(unit);
    length += unit.compact.length;
  }
  if (run.length < 2) return [];
  const text = run.map((unit) => unit.text).join(" ");
  const { equal, refs } = equalParts(text, [part.segment], context);
  return equal && refs.length === 0 ? run : [];
}

/** Words that end with a period inside a sentence. A single letter, as in "e.g.", counts too. */
const ABBREVIATIONS: ReadonlySet<string> = new Set(
  (
    "approx assn ave bros capt ch co col corp cu dept dr ed eds esp est etc " +
    "fig figs ft gen hr hrs inc incl jr lb lbs lt ltd max mi min mr mrs ms " +
    "no nos oz p pg pp prof rev sec sgt sq sr st vol vols vs"
  ).split(" "),
);

/** The sentences of normalized text. A doubtful end, such as one after an abbreviation, doesn't count. */
function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  let from = 0;
  for (const { index } of text.matchAll(
    /(?<=[.!?]["')\]]*) (?=["'([]*\p{Lu})/gu,
  )) {
    const before = text.slice(from, index).replace(/["')\]]+$/, "");
    const word = /(\p{L}+)\.$/u.exec(before)?.[1]?.toLowerCase();
    if (before.endsWith("..")) continue;
    if (word !== undefined && (word.length === 1 || ABBREVIATIONS.has(word)))
      continue;
    sentences.push(text.slice(from, index));
    from = index + 1;
  }
  return [...sentences, text.slice(from)];
}

/** Another name that the book's text uses for an item, by the item's name. */
const OTHER_NAMES: ReadonlyMap<string, string> = new Map([
  ["medkit", "medical toolkit"],
]);
/** The words that show that the item's name ended before them. Any other word may belong to the name of another item, as "can" in "test crab can". */
const AFTER_NAME =
  /^(?:e?s)? (?:is|are|has|have|adds?|gives?|grants?|provides?|emits?|counteracts?) /;

/** Whether text is about the item in `grade`, such as "A tactical claw kit adds …", and names no other grade, whether or not the page has a heading for it. */
function isAbout(
  text: string,
  item: string,
  grade: string,
  grades: string[],
): boolean {
  const words = normalizeLabel(text);
  const subject = words.replace(/^(?:an?|the) /, "");
  if (!subject.startsWith(`${grade} `)) return false;
  const name = normalizeLabel(item);
  const about = subject.slice(grade.length + 1);
  const isNamed = [name, OTHER_NAMES.get(name)].some(
    (form) =>
      form !== undefined &&
      about.startsWith(form) &&
      AFTER_NAME.test(about.slice(form.length)),
  );
  if (!isNamed) return false;
  return ![...GRADES, ...grades].some(
    (g) =>
      g !== grade &&
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegExp(g)}(?![\\p{L}\\p{N}])`,
        "u",
      ).test(words),
  );
}

/** The ways, by their first part, to split a block of the common part into whole paragraphs that the page prints under the grades they name. */
function splits(
  unit: Unit,
  page: Page,
  context: RefContext,
): Map<number, Take> {
  const found = new Map<number, Take>();
  if (page.grades.length === 0) return found;
  if (unit.group !== COMMON || !isJoinable(unit)) return found;
  const { parts, grades } = page;
  const sentences = sentencesOf(normalizeText(unit.text));
  /** Of each sentence, the letters before its first reference, and how many there are with and without references. */
  const sizes = sentences.map((sentence) => {
    const all = compact(sentence);
    const refs = pageRefs(sentence, context);
    const start = refs[0]?.start ?? sentence.length;
    return {
      sure: compact(sentence.slice(0, start)),
      most: all.length,
      least: refs.reduce((n, ref) => n - compact(ref.text).length, all.length),
    };
  });
  const fits = (text: string, group: string, isFirst: boolean): boolean => {
    if (group === COMMON) return isFirst;
    const grade = /^grade \d+ (.+)$/.exec(group)?.[1];
    return (
      grade !== undefined &&
      grades.includes(grade) &&
      isAbout(text, page.heading.name, grade, grades)
    );
  };
  /** By sentence and stretch, the first part from which on no split goes on, so that each place is tried once. */
  const limits = new Map<string, number>();
  /** The rest of a split, from sentence `from` on, in the part `at` and later ones. */
  const rest = (
    from: number,
    at: number,
  ): Pick<Take, "parts" | "refs"> | undefined => {
    const { segment, group, stretch, compact: whole } = parts[at]!;
    if (segment.kind !== "paragraph" || whole === "") return undefined;
    if (!whole.startsWith(sizes[from]!.sure)) return undefined;
    let most = 0;
    let least = 0;
    for (let end = from + 1; end <= sentences.length; end++) {
      most += sizes[end - 1]!.most;
      least += sizes[end - 1]!.least;
      if (most < whole.length) continue;
      if (least > whole.length) break;
      const text = sentences.slice(from, end).join(" ");
      const { equal, refs } = equalParts(text, [segment], context);
      if (!equal || !fits(text, group, from === 0)) continue;
      if (end === sentences.length)
        return from === 0 ? undefined : { parts: [at], refs };
      const key = `${end} ${stretch}`;
      const limit = limits.get(key) ?? parts.length;
      for (let next = at + 1; next < limit; next++) {
        if (parts[next]!.stretch !== stretch) continue;
        const later = rest(end, next);
        if (later === undefined) continue;
        return {
          parts: [at, ...later.parts],
          refs: [...refs, ...later.refs],
        };
      }
      limits.set(key, Math.min(limit, at + 1));
    }
    return undefined;
  };
  parts.forEach((_, first) => {
    const split = rest(0, first);
    if (split === undefined) return;
    found.set(first, {
      ...split,
      next: { at: split.parts.at(-1)! + 1 },
      note: "split into paragraphs that the page prints under its grades",
    });
  });
  if (found.size === 0) return found;
  const accept: Accept = (i) => parts[i]?.group === unit.group;
  const isWhole = parts.some(
    (_, at) => takeText(unit, page, { at }, context, accept).length > 0,
  );
  return isWhole ? new Map() : found;
}

interface Match {
  unit: number;
  take: Take;
}

/** The matches in printed order that cover the most text. Blocks matched as one paragraph share their take. */
function align(units: Unit[], page: Page, context: RefContext): Match[] {
  const { parts } = page;
  const best = Array.from({ length: units.length + 1 }, () =>
    new Array<number>(parts.length + 1).fill(0),
  );
  const chosen = new Map<
    string,
    { matches: Match[]; unit: number; part: number }
  >();
  for (let u = units.length - 1; u >= 0; u--) {
    const split = splits(units[u]!, page, context);
    for (let p = parts.length - 1; p >= 0; p--) {
      const key = `${u} ${p}`;
      best[u]![p] = Math.max(best[u + 1]![p]!, best[u]![p + 1]!);
      const offer = (
        matches: Match[],
        weight: number,
        unit: number,
        part: number,
      ): void => {
        const value = weight + best[unit]![part]!;
        if (value < best[u]![p]!) return;
        if (value === best[u]![p] && chosen.has(key)) return;
        best[u]![p] = value;
        chosen.set(key, { matches, unit, part });
      };
      // Neighbouring blocks may share a sorted run, so a chain goes on until the run is used up.
      const chain = (
        at: number,
        place: Place,
        matches: Match[],
        sum: number,
      ): void => {
        const unit = units[at];
        if (unit === undefined) return;
        const accept: Accept = (i) => parts[i]?.group === unit.group;
        for (const take of takes(unit, page, place, context, accept)) {
          const all = [...matches, { unit: at, take }];
          const weight = sum + 1 + unit.compact.length;
          const part = resume(take.next);
          if (part !== undefined) offer(all, weight, at + 1, part);
          if (take.next.left !== undefined)
            chain(at + 1, take.next, all, weight);
        }
      };
      chain(u, { at: p }, [], 0);
      const pieces = split.get(p);
      if (pieces !== undefined)
        offer(
          [{ unit: u, take: pieces }],
          0.5 + units[u]!.compact.length,
          u + 1,
          pieces.next.at,
        );
      const run = joined(units, u, parts[p]!, context);
      if (run.length === 0) continue;
      const take: Take = {
        parts: [p],
        next: { at: p + 1 },
        refs: [],
        note: "printed as one paragraph with its neighbours",
      };
      // It weighs less than any match of the same text without joining, and more than one that leaves out a block.
      offer(
        run.map((_, i) => ({ unit: u + i, take })),
        0.5 + parts[p]!.compact.length,
        u + run.length,
        p + 1,
      );
    }
  }
  const matches: Match[] = [];
  for (let u = 0, p = 0; u < units.length && p < parts.length;) {
    const choice = chosen.get(`${u} ${p}`);
    if (choice !== undefined) {
      matches.push(...choice.matches);
      u = choice.unit;
      p = choice.part;
    } else if (best[u + 1]![p] === best[u]![p]) u++;
    else p++;
  }
  return matches;
}

const wordsOf = (text: string): string[] =>
  normalizeText(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

interface Near {
  parts: number[];
  score: number;
}

/** The neighbouring free parts in `[from, to)` of one page that share the most words with `text`, at least one half. */
function mostSimilar(
  text: string,
  parts: Part[],
  words: string[][],
  from: number,
  to: number,
  free: Accept,
): Near | undefined {
  const want = wordsOf(text);
  const counts = new Map<string, number>();
  for (const w of want) counts.set(w, (counts.get(w) ?? 0) + 1);
  let found: Near | undefined;
  for (let start = from; start < to; start++) {
    const left = new Map(counts);
    let shared = 0;
    let size = 0;
    for (let end = start; end < to && free(end); end++) {
      if (parts[end]!.stretch !== parts[start]!.stretch) break;
      for (const w of words[end]!) {
        size++;
        const n = left.get(w) ?? 0;
        if (n > 0) {
          shared++;
          left.set(w, n - 1);
        }
      }
      // From here on the overlap stays below one half.
      if (size > 3 * want.length) break;
      const score = (2 * shared) / (want.length + size);
      if (score >= 0.5 && score > (found?.score ?? 0))
        found = {
          parts: Array.from({ length: end - start + 1 }, (_, i) => start + i),
          score,
        };
    }
  }
  return found;
}

const SMALL_WORD = /^(?:a|an|and|at|by|for|from|in|of|on|or|the|to|with)$/;
/** Words that make a sentence of a title, as in "Crabs Can Swim". */
const SENTENCE_WORD =
  /n't$|^(?:cannot|no|not|never|none|nothing|nobody|only|unless|without|(?:add|appl(?:y|ie)|allow|become|begin|can|cause|come|cost|could|count|deal|die|do|doe|double|end|enter|fall|fly|flie|gain|get|give|go|goe|grant|halve|heal|ignore|impose|increase|keep|leave|let|lose|make|may|might|move|must|need|open|reduce|regain|require|roll|shall|should|start|stop|swim|take|treat|turn|use|want|will|would)s?|am|are|be|been|being|did|had|has|have|is|was|were)$/i;

/** Whether a caption or map label is only a name or a distance. When that isn't plain, the answer is no. */
function isLabel(text: string): boolean {
  const plain = normalizeText(text);
  if (/^(?:\d+ square = )?\d+ (?:feet|foot|miles?)$/i.test(plain)) return true;
  const words = plain.split(" ");
  return (
    words.length <= 4 &&
    words.every(
      (w) =>
        /^\p{L}[\p{L}'-]*$/u.test(w) &&
        !SENTENCE_WORD.test(w) &&
        (!/^\p{Ll}/u.test(w) || SMALL_WORD.test(w)),
    )
  );
}

/** The parts of a group before its first ability, nested action or section. */
function statistics({ parts, heading }: Page, group: string): Part[] {
  const own = parts.filter((p) => p.group === group);
  const end = own.findIndex(
    ({ segment: { kind, heading: h }, stretch }) =>
      kind === "ability" ||
      kind === "placeholder" ||
      stretch !== own[0]!.stretch ||
      (h !== undefined && (isActivation(h) || !sameName(h, heading))),
  );
  return end < 0 ? own : own.slice(0, end);
}

/** Whether a field under a grade repeats the common part's field word for word. */
function repeatsCommon(part: Part, page: Page): boolean {
  const { field } = part.segment;
  if (field === undefined || !part.group.startsWith("grade ")) return false;
  if (!statistics(page, part.group).includes(part)) return false;
  const label = normalizeLabel(field.label);
  const common = statistics(page, COMMON).flatMap(({ segment }) =>
    segment.field !== undefined && normalizeLabel(segment.field.label) === label
      ? [normalizeText(segment.field.value)]
      : [],
  );
  const value = normalizeText(field.value);
  return common.length > 0 && common.every((c) => c === value);
}

/** Whether a block used another part of the unbroken run of parts of one kind around `index`. */
function isPartlyUsed(
  index: number,
  parts: Part[],
  used: ReadonlySet<number>,
): boolean {
  const { kind } = parts[index]!.segment;
  for (const step of [-1, 1])
    for (let i = index + step; parts[i]?.segment.kind === kind; i += step)
      if (used.has(i)) return true;
  return false;
}

/** A matched heading, by its part and its unit. */
interface MatchedHeading {
  heading: Heading;
  part: number;
  unit: number;
}

/** Whether `skips` holds for everything between two places. */
function onlyBetween(
  a: number,
  b: number,
  skips: (index: number) => boolean,
): boolean {
  for (let i = Math.min(a, b) + 1; i < Math.max(a, b); i++)
    if (!skips(i)) return false;
  return true;
}

/** Whether a block id's page may show a field that its blocks and rows lack. */
function isHarmless(part: RowPart, equipment: boolean): boolean {
  const label = part.segment.field?.label ?? "";
  return (
    namesGrade(part) ||
    (!equipment &&
      (ACTIVATION_LABELS.has(normalizeLabel(label)) ||
        SORTABLE.has(normalizeLabel(label)) ||
        meaningOf(label) !== undefined))
  );
}

/** Why an unused part doesn't stop the entry from being confirmed. For a block id, a table or an unknown label always does. */
function noteOf(
  index: number,
  page: Page,
  byBlock: boolean,
  harmless: boolean,
  matched: MatchedHeading[],
  used: ReadonlySet<number>,
  namedTwice: boolean,
): string | undefined {
  const part = page.parts[index]!;
  const { heading: h, field, kind, grade } = part.segment;
  if (kind === "placeholder") return undefined;
  if (kind === "heading" && h !== undefined && grade === undefined) {
    const isRepeated = (i: number): boolean => {
      const between = page.parts[i]!.segment.heading;
      return between !== undefined && sameName(between, h);
    };
    const repeats = matched.some(({ heading, part: at }) => {
      if (!sameName(heading, h)) return false;
      // Past any other part, the heading would change what the text below it belongs to. The first one doesn't when the book prints the name twice too.
      if (!(namedTwice && index === 0) && !onlyBetween(at, index, isRepeated))
        return false;
      if (isBare(h)) return true;
      const { equal, note } = sameHeading(heading, h);
      return equal && note === undefined;
    });
    if (repeats) return "repeats a matched heading";
  }
  if (
    field !== undefined &&
    /^[-\u2010-\u2015\u2212]$/.test(field.value.trim())
  )
    return "a field without a value";
  if (repeatsCommon(part, page)) return "repeats the common part's field";
  if (!byBlock) return undefined;
  if (kind === "table-row" || part.segment.text.startsWith(UNCLEAR_TABLE))
    return undefined;
  if (field !== undefined)
    // Beside a field that a block used, it is text that the blocks lack.
    return harmless && !isPartlyUsed(index, page.parts, used)
      ? "a labelled field of the page"
      : undefined;
  return part.elsewhere ? "under another heading" : undefined;
}

/** Whether a part is only the title of the grade table below it: no text of its own, and every row in `compared`. */
function titlesGradeTable(
  index: number,
  parts: Part[],
  compared: ReadonlySet<number>,
): boolean {
  const { segment, stretch } = parts[index]!;
  const title = segment.heading;
  if (segment.kind !== "heading" || title === undefined) return false;
  if (title.name !== "Improvements" || !isBare(title)) return false;
  let end = index + 1;
  while (compared.has(end) && parts[end]!.stretch === stretch) end++;
  if (end === index + 1) return false;
  const next = parts[end]?.segment;
  return (
    next === undefined ||
    (next.heading !== undefined && next.heading.depth <= title.depth)
  );
}

interface Outcome {
  result: "differs" | "book-only";
  aon?: string;
  url?: string;
  mark?: Mark;
  note?: string;
}

const unusedResult = (item: BookItem, segment: Segment): BlockResult => ({
  item: item.id,
  result: segment.kind === "placeholder" ? "placeholder" : "aon-only",
  aon: segment.action?.key ?? segment.text,
  ...(segment.page !== undefined && { url: segment.page.url.href }),
});

/** A part as the comparison of the item's rows needs it. */
function rowPart(
  part: Part,
  page: Page,
  used: boolean,
  reported: boolean,
): RowPart {
  const { segment, group, url } = part;
  const grade = /^grade \d+ ([^/]*)$/.exec(group)?.[1];
  return {
    segment,
    used,
    reported: reported || repeatsCommon(part, page),
    group,
    statistic: group !== OUTSIDE && statistics(page, group).includes(part),
    ...(grade !== undefined && { grade }),
    ...(url !== undefined && { url }),
  };
}

function comparePart(
  item: BookItem,
  located: Located,
  context: RefContext,
): { result: ItemResult; matches: number } {
  const page = pageOf(item, located);
  const { parts } = page;
  const graded = located.segments.some((s) => s.grade !== undefined);
  const units = unitsOf(item, page.heading, graded);
  for (const unit of units) {
    if (unit.kind !== "text") continue;
    const text = normalizeText(unit.text);
    const refs = pageRefs(text, context);
    if (refs.length === 0) continue;
    unit.refAt = compact(text.slice(0, refs[0]!.start)).length;
    unit.cut = refs.reduceRight(
      (rest, { start, end }) =>
        rest.slice(0, start).trimEnd() + rest.slice(end),
      text,
    );
    unit.least = refs.reduce(
      (length, ref) => length - compact(ref.text).length,
      unit.compact.length,
    );
  }

  const taken = new Map<number, Take>();
  const used = new Set<number>();
  const use = (indexes: number[]): void => indexes.forEach((p) => used.add(p));
  for (const { unit, take } of align(units, page, context)) {
    taken.set(unit, take);
    use(take.parts);
  }
  const byBlocks = new Set(used);
  /** The text of parts of one page and, for an action's page, its address. */
  const shown = (indexes: number[]): { aon: string; url?: string } => {
    const url = parts[indexes[0]!]!.url;
    return {
      aon: indexes.map((p) => parts[p]!.segment.text).join("\n"),
      ...(url !== undefined && { url }),
    };
  };

  const matched: MatchedHeading[] = [];
  for (const [unit, take] of taken) {
    if (units[unit]!.kind !== "heading") continue;
    const part = take.parts[0]!;
    matched.push({ heading: parts[part]!.segment.heading!, part, unit });
  }
  if (item.byBlock && units[0]?.kind === "text" && taken.has(0)) {
    // The run-in name, printed before the first block's text, was compared with the page's heading.
    use([page.headingAt]);
    matched.push({ heading: page.heading, part: page.headingAt, unit: -1 });
  }

  const free: Accept = (p) =>
    p < parts.length &&
    !used.has(p) &&
    parts[p]!.segment.kind !== "placeholder";
  const outcomes = new Map<number, Outcome>();
  units.forEach((unit, u) => {
    // The caller asked for each block of a block id, so none of them is set aside.
    if (taken.has(u) || item.byBlock) return;
    const bb = unit.blocks.at(-1)!;
    if (unit.kind !== "heading" && bb.block.kind !== "caption") return;
    const name = bookHeading(bb);
    // Nothing of the entry stands before its first heading, so no text changes its owner.
    const isFirst =
      u === 0 && normalizeLabel(name.name) === normalizeLabel(item.name);
    const isRepeated = (i: number): boolean => {
      const other = units[i]!;
      const last = other.blocks.at(-1)!;
      return (
        last.block.kind === "caption" ||
        (other.kind === "heading" && sameName(bookHeading(last), name))
      );
    };
    if (
      isBare(name) &&
      matched.some(
        (m) =>
          sameName(m.heading, name) &&
          (bb.block.kind === "caption" ||
            isFirst ||
            onlyBetween(m.unit, u, isRepeated)),
      )
    )
      outcomes.set(u, {
        result: "book-only",
        note: "repeats a matched heading",
      });
  });
  units.forEach((unit, u) => {
    if (taken.has(u) || outcomes.has(u)) return;
    for (let p = 0; p < parts.length; p++) {
      const take = takes(unit, page, { at: p }, context, free)[0];
      if (take === undefined) continue;
      use(take.parts);
      outcomes.set(u, {
        result: "differs",
        mark: "moved",
        ...shown(take.parts),
      });
      return;
    }
  });

  const words = parts.map(({ segment }) => wordsOf(partText(segment)));
  const closest = (u: number): Near | undefined => {
    let from = 0;
    let to = parts.length;
    for (const [other, take] of taken) {
      if (other < u) from = Math.max(from, Math.max(...take.parts) + 1);
      else to = Math.min(to, ...take.parts);
    }
    return mostSimilar(units[u]!.text, parts, words, from, to, free);
  };
  const open = new Map<number, Near>();
  units.forEach((_, u) => {
    const near = taken.has(u) || outcomes.has(u) ? undefined : closest(u);
    if (near !== undefined) open.set(u, near);
  });
  while (open.size > 0) {
    const [u, near] = [...open].reduce((a, b) =>
      b[1].score > a[1].score ? b : a,
    );
    // Parts only get used, so a pairing that lost none is still the closest.
    if (near.parts.some((p) => used.has(p))) {
      const again = closest(u);
      if (again === undefined) open.delete(u);
      else open.set(u, again);
      continue;
    }
    open.delete(u);
    use(near.parts);
    const { traits } = units[u]!.blocks.at(-1)!;
    const aonTraits = parts[near.parts[0]!]!.segment.traits;
    const mark =
      traits !== undefined && aonTraits !== undefined
        ? sameTraits(traits, aonTraits).mark
        : undefined;
    outcomes.set(u, { result: "differs", mark, ...shown(near.parts) });
  }

  const results: BlockResult[] = [];
  units.forEach((unit, u) => {
    const take = taken.get(u);
    const { kind } = unit.blocks.at(-1)!.block;
    let outcome: Omit<BlockResult, "item">;
    if (take !== undefined) {
      const note = [take.note, unit.note].filter(Boolean).join("; ");
      outcome = {
        result: take.refs.length > 0 ? "match-ref" : "match",
        ...shown(take.parts),
        ...(take.refs.length > 0 && { refs: take.refs }),
        ...(note !== "" && { note }),
      };
    } else {
      const { result, aon, url, mark, note }: Outcome = outcomes.get(u) ?? {
        result: "book-only",
        note:
          !item.byBlock &&
          (kind === "caption" || kind === "map-label") &&
          isLabel(unit.text)
            ? `a ${kind.replace("-", " ")}`
            : undefined,
      };
      outcome = {
        result,
        ...(aon !== undefined && { aon }),
        ...(url !== undefined && { url }),
        ...(mark !== undefined && { mark }),
        ...(note !== undefined && { note }),
      };
    }
    for (const bb of unit.blocks)
      results.push({
        item: item.id,
        block: bb.block.id,
        textSha: bb.block.textSha,
        class: bb.block.class,
        book: bb.text || unit.text,
        ...outcome,
      });
  });
  const matches = results.filter(isMatch).length;
  const rowParts = parts.map((part, p) =>
    rowPart(part, page, byBlocks.has(p), used.has(p)),
  );
  const rows = compareRows(item, rowParts);
  results.push(...rows.results);
  // The name that starts the book's entry was set aside, so the page's may be too.
  const namedTwice = outcomes.get(0)?.result === "book-only";
  parts.forEach(({ segment }, p) => {
    if (used.has(p) || rows.used.has(p)) return;
    const note =
      noteOf(
        p,
        page,
        item.byBlock,
        isHarmless(rowParts[p]!, rows.equipment),
        matched,
        used,
        namedTwice,
      ) ??
      (titlesGradeTable(p, parts, rows.gradeRows)
        ? "the heading of the grade table, which was compared"
        : undefined);
    results.push({
      ...unusedResult(item, segment),
      ...(note !== undefined && { note }),
    });
  });
  return {
    result: {
      id: item.id,
      confirmed: taken.size > 0 && results.every(isConfirmed),
      results,
      notes: [...located.notes],
      clarifications: [],
    },
    matches,
  };
}

const isMatch = ({ result }: BlockResult): boolean =>
  result === "match" || result === "match-ref";

const isConfirmed = (r: BlockResult): boolean =>
  r.blocking !== true &&
  (isMatch(r) ||
    (r.note !== undefined &&
      (r.result === "book-only" || r.result === "aon-only")));

/** The parts that no other part holds: text around an inner heading of the same name belongs to the entry too. */
function outermost(located: Located[]): Located[] {
  const texts = located.map((part) =>
    part.segments.map((s) => JSON.stringify({ ...s, stretch: undefined })),
  );
  const holds = (outer: string[], inner: string[]): boolean =>
    outer.some((_, from) => inner.every((s, i) => outer[from + i] === s));
  return located.filter((_, i) =>
    texts.every((outer, o) => {
      const inner = texts[i]!;
      if (o === i || outer.length < inner.length) return true;
      if (outer.length === inner.length && o > i) return true;
      return !holds(outer, inner);
    }),
  );
}

/** The types on the headings of a part that have the entry's name. */
const typesOf = ({ heading, segments }: Located): Heading[] =>
  [
    heading,
    ...segments.flatMap(({ heading: h, grade }) =>
      h !== undefined && grade === undefined && sameName(h, heading) ? [h] : [],
    ),
  ]
    .filter(({ type }) => type?.trim())
    .map(({ type }) => ({ name: "", type, actions: "", depth: 0 }));

/** Whether the types show that two parts are different entries of one name, such as a spell and a feat. */
function isOtherEntry(part: Located, used: Located): boolean {
  if (!part.heading.type?.trim()) return false;
  const types = typesOf(used);
  return (
    types.length > 0 &&
    typesOf(part).every((a) =>
      types.every((b) => !sameHeading(a, b).equal && !sameHeading(b, a).equal),
    )
  );
}

/** Tries each separate part in `located` and keeps the one with the most confirmed blocks; cells of its rows don't count, because another item's page may agree with them. The others' text is reported unless they are other entries. `used` is the index in `located` of the part compared, -1 without one. */
export function compareItem(
  item: BookItem,
  located: Located[],
  context: RefContext,
): { result: ItemResult; used: number } {
  let best:
    | { result: ItemResult; matches: number; open: number; part: Located }
    | undefined;
  const separate = outermost(located);
  for (const part of separate) {
    const { result, matches } = comparePart(item, part, context);
    const open = result.results.filter((r) => !isConfirmed(r)).length;
    if (
      best === undefined ||
      matches > best.matches ||
      (matches === best.matches && open < best.open)
    )
      best = { result, matches, open, part };
  }
  if (best === undefined)
    return {
      result: {
        id: item.id,
        confirmed: false,
        results: [{ item: item.id, result: "wrong-page", book: item.name }],
        notes: [],
        clarifications: [],
      },
      used: -1,
    };
  const { result, part: used } = best;
  const others = separate.filter((part) => part !== used);
  if (others.length > 0) {
    const names = others.map((part) => `"${headingText(part.heading)}"`);
    result.notes.push(
      `compared with the heading "${headingText(used.heading)}", not with ${names.join(", ")}`,
    );
  }
  for (const part of others) {
    if (isOtherEntry(part, used)) continue;
    result.confirmed = false;
    result.results.push(...part.segments.map((s) => unusedResult(item, s)));
  }
  return { result, used: located.indexOf(used) };
}
