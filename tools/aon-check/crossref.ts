// SPDX-License-Identifier: Apache-2.0
// Page references that a page may lack or reword (AON-008).
import { normalizeLabel, normalizeText } from "./normalize.ts";
import type { Segment } from "./types.ts";

/** Book titles and corpus heading names, normalized with `normalizeLabel`. */
export interface RefContext {
  titles: string[];
  headings: ReadonlySet<string>;
}

export interface Ref {
  start: number;
  end: number;
  text: string;
}

const PAGE_IN_PARENTHESIS =
  /^(?:(?:see|as described in|as explained in) )?(?:(.+) )?page \d{1,3}$/;
const TITLE_AND_NUMBER = /^(.+) \d{1,3}$/;
const PAGE_AFTER_RULE = /[^\s;]; page \d{1,3}$/;
/** One page; after "pages" also a range, or a list that ends in "and". A digit, unit or decimal right behind it means that the number isn't a page. The last number of a list may be a count, as in "on pages 12 and 30 crabs", so the list is read only before punctuation or the end, and not before a comma and another number, as in "on pages 12 and 30, 40, or 50 crabs". */
const PAGE_IN_SENTENCE =
  /(?<![\p{L}\p{N}-])(?:on|see) (?:page \d{1,3}|pages \d{1,3}(?:-\d{1,3})?(?:(?:, \d{1,3}(?:-\d{1,3})?)*,? and \d{1,3}(?:-\d{1,3})?(?=$|[.,;:!?)])(?!, (?:(?:and|or) )?\d)|(?!(?:, \d{1,3}(?:-\d{1,3})?)*,? and \d)))(?![\p{L}\p{N}%-]|[.,]\d)/gu;

/** A name in lower case may be a rule, as in "(hover on page 12)". */
const isName = (text: string) => /^[\p{Lu}\d]/u.test(text);

function bookTitles(context: RefContext): string[] {
  return context.titles
    .flatMap((title) => [
      title,
      title.replace(/^(?:starfinder|pathfinder) /, ""),
    ])
    .sort((a, b) => b.length - a.length);
}

/** The title in a parenthesis that ends in "page N"; undefined for any other. */
function pageTitle(inner: string): string | undefined {
  const page = PAGE_IN_PARENTHESIS.exec(inner);
  return page === null ? undefined : (page[1] ?? "").replace(/(?:^| )on$/, "");
}

function isWholeRef(
  inner: string,
  titles: string[],
  context: RefContext,
): boolean {
  const heading = pageTitle(inner);
  if (heading === "") return true;
  if (
    heading !== undefined &&
    isName(heading) &&
    context.headings.has(normalizeLabel(heading))
  )
    return true;
  const title = TITLE_AND_NUMBER.exec(inner)?.[1];
  return (
    title !== undefined &&
    isName(title) &&
    titles.includes(normalizeLabel(title))
  );
}

/** The references in `book`, a text from `normalizeText`, in order. */
export function pageRefs(book: string, context: RefContext): Ref[] {
  const titles = bookTitles(context);
  const spans: [number, number][] = [];
  for (const match of book.matchAll(/\(([^()]*)\)/g)) {
    const inner = match[1] ?? "";
    const end = match.index + match[0].length;
    if (isWholeRef(inner, titles, context)) spans.push([match.index, end]);
    else if (PAGE_AFTER_RULE.test(inner))
      spans.push([match.index + 1 + inner.lastIndexOf(";"), end - 1]);
  }
  let depth = 0;
  const depths = book.split("").map((c) => {
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    return depth;
  });
  for (const match of book.matchAll(PAGE_IN_SENTENCE)) {
    // Inside a parenthesis it stands beside a rule.
    if (depths[match.index] !== 0) continue;
    // Pages are listed in rising order.
    const numbers = (match[0].match(/\d+/g) ?? []).map(Number);
    if (numbers.some((n, i) => n <= (numbers[i - 1] ?? 0))) continue;
    let end = match.index + match[0].length;
    if (book.startsWith(" of ", end)) {
      const from = end + " of ".length;
      const title = titles.find((t) => {
        const printed = book.slice(from, from + t.length);
        return (
          isName(printed) &&
          normalizeLabel(printed) === t &&
          !/^[\p{L}\p{N}]/u.test(book.slice(from + t.length))
        );
      });
      if (title !== undefined) end = from + title.length;
    }
    spans.push([match.index, end]);
  }
  return spans
    .sort((a, b) => a[0] - b[0])
    .map(([start, end]) => ({ start, end, text: book.slice(start, end) }));
}

/** How one character of the page's text compares: as printed, without case, as any dash, as the space between two parts, or as a `;` or `,` that may be missing. */
type Kind = "exact" | "label" | "dash" | "join" | "separator";
interface PageText {
  chars: string[];
  kinds: Kind[];
}

const ENDS_IN_ICON =
  /\[(?:one-action|two-actions|three-actions|free-action|reaction)\]$/;
const STARTS_WITH_ICON =
  /^\[(?:one-action|two-actions|three-actions|free-action|reaction)\]/;

/** Undefined when a part can't be compared as text. */
function pageText(parts: Segment[]): PageText | undefined {
  const page: PageText = { chars: [], kinds: [] };
  const add = (text: string, kind: Kind = "exact") => {
    for (const c of text.split("")) {
      page.chars.push(c);
      page.kinds.push(kind);
    }
  };
  let before = "";
  for (const [i, part] of parts.entries()) {
    if (part.kind === "placeholder" || part.kind === "table-row")
      return undefined;
    const next = parts[i + 1];
    let text = normalizeText(part.text);
    // A bullet alone belongs to the next part.
    if (text === "" && part.text.trim() === "•" && next !== undefined) continue;
    if (text === "") return undefined;
    const fieldFollows = part.kind === "field" && next?.kind === "field";
    if (fieldFollows) text = text.replace(/[;,]$/, "");

    if (
      before !== "" &&
      !ENDS_IN_ICON.test(before) &&
      !STARTS_WITH_ICON.test(text)
    )
      add(" ", "join");
    before = text;

    const label = normalizeText(part.field?.label ?? "");
    const { heading } = part;
    if (
      i === 0 &&
      next !== undefined &&
      heading !== undefined &&
      !heading.type &&
      !heading.level &&
      !heading.actions &&
      !heading.rest &&
      normalizeLabel(heading.name) === normalizeLabel(text)
    ) {
      // The printed name of a run-in paragraph, "Name:".
      add(text, "label");
      add(":");
      before = `${text}:`;
    } else if (
      part.kind === "field" &&
      label !== "" &&
      text.startsWith(label)
    ) {
      add(label, "label");
      const value = text.slice(label.length);
      if (/^ [-—]$/.test(value)) {
        add(" ");
        add("-", "dash");
      } else add(value);
    } else add(text);
    if (fieldFollows) add(";", "separator");
  }
  return page;
}

/** Words of a reference that say nothing without its title or page. */
const LEADING_WORDS: ReadonlySet<string> = new Set([
  "and",
  "as",
  "described",
  "explained",
  "in",
  "of",
  "on",
  "or",
  "page",
  "pages",
  "see",
]);

/** Where the page's text can go on after some of the reference's own words, in their order, from `from`. */
function rewordedEnds(ref: string, page: PageText, from: number): number[] {
  const inParenthesis = ref.startsWith("(");
  const inner = inParenthesis ? ref.slice(1, -1) : ref;
  const own = inner.split(" ");
  let end = from;
  while (page.kinds[end] === "exact" && end - from <= ref.length) end++;
  const text = page.chars.slice(from, end).join("");
  if (inParenthesis && !text.startsWith("(")) return [];

  const ends: number[] = [];
  // A number in the title itself stays with the whole title.
  const title = inParenthesis ? pageTitle(inner) : undefined;
  if (title) {
    const upToTitle = inner.slice(0, inner.indexOf(title) + title.length);
    for (const kept of [title, upToTitle])
      if (text.startsWith(`(${kept})`)) ends.push(from + kept.length + 2);
  }
  let at = inParenthesis ? 1 : 0;
  let next = 0;
  let telling = false;
  let pageWord = false;
  for (;;) {
    const word = own.findIndex((w, i) => i >= next && text.startsWith(w, at));
    if (word < 0) return ends;
    const found = own[word] ?? "";
    next = word + 1;
    at += found.length;
    const isNumber = /^\d[\d–,-]*$/.test(found);
    // A number that lost its "page" could be read as part of the rule.
    if (isNumber && !pageWord) return ends;
    if (/^pages?$/.test(found)) pageWord = true;
    if (!LEADING_WORDS.has(found)) telling = true;
    if (telling && !inParenthesis) ends.push(from + at);
    if (telling && inParenthesis && text.charAt(at) === ")")
      ends.push(from + at + 1);
    if (text.charAt(at) !== " ") return ends;
    at++;
  }
}

/** Whether `book` equals `parts` in order, and which references were left out. A `;` or `,` at a boundary is ignored only between two `field` parts, and case only in a field's label. */
export function equalParts(
  book: string,
  parts: Segment[],
  context: RefContext,
): { equal: boolean; refs: string[] } {
  const different = { equal: false, refs: [] };
  const text = normalizeText(book);
  const page = pageText(parts);
  if (text === "" || page === undefined || page.chars.length === 0)
    return different;
  const { chars, kinds } = page;

  /** Compares as printed from `i` and `j`, up to a difference or a place in `stops` after `i`. */
  const walk = (i: number, j: number, stops?: ReadonlyMap<number, unknown>) => {
    const start = i;
    while (i === start || !stops?.has(i)) {
      const c = text.charAt(i);
      // Past the end of the page there is no kind and no character, so nothing is equal.
      const kind = kinds[j];
      if (kind === "separator") {
        if (c === ";" || c === ",") {
          i++;
          // Beside an icon the page's text has no space to compare.
          if (kinds[j + 1] !== "join" && text.charAt(i) === " ") i++;
        }
        j++;
        continue;
      }
      const equal =
        kind === "label"
          ? c.toLowerCase() === chars[j]?.toLowerCase()
          : kind === "dash"
            ? c === "-" || c === "—"
            : c === chars[j];
      if (!equal) break;
      i++;
      j++;
    }
    return { i, j };
  };
  const atEnd = (i: number, j: number) =>
    i === text.length && j === chars.length;

  const printed = walk(0, 0);
  if (atEnd(printed.i, printed.j)) return { equal: true, refs: [] };

  const refs = pageRefs(text, context);
  let rest = "";
  let last = 0;
  for (const ref of refs) {
    rest += text.slice(last, ref.start);
    last = ref.end;
  }
  rest += text.slice(last);
  if (refs.length === 0 || !/[\p{L}\p{N}]/u.test(rest)) return different;

  // Where the text may leave a reference out, with one of the spaces around it, or reword it.
  interface Branch {
    ref: Ref;
    resume?: number;
    reword?: boolean;
  }
  const branches = new Map<number, Branch>();
  for (const ref of refs) {
    const spaceBefore = text.charAt(ref.start - 1) === " ";
    const afterRule = ref.text.startsWith(";");
    if (spaceBefore) {
      branches.set(ref.start - 1, { ref, resume: ref.end });
      branches.set(ref.start, { ref, reword: true });
      continue;
    }
    const before = text.slice(0, ref.start);
    const spaceAfter =
      (before === "" || ENDS_IN_ICON.test(before)) &&
      text.charAt(ref.end) === " ";
    branches.set(ref.start, {
      ref,
      resume: ref.end + (spaceAfter ? 1 : 0),
      reword: !afterRule,
    });
  }

  const failed = new Set<string>();
  const search = (i: number, j: number): string[] | undefined => {
    const key = `${i}:${j}`;
    if (failed.has(key)) return undefined;
    const far = walk(i, j, branches);
    if (atEnd(far.i, far.j)) return [];
    if (far.i > i && branches.has(far.i)) {
      const found = search(far.i, far.j);
      if (found !== undefined) return found;
    }
    const branch = branches.get(i);
    if (branch !== undefined) {
      const { ref, resume, reword } = branch;
      const ways: [number, number][] = [];
      if (resume !== undefined) ways.push([resume, j]);
      if (reword)
        for (const end of rewordedEnds(ref.text, page, j))
          ways.push([ref.end, end]);
      for (const [nextI, nextJ] of ways) {
        const found = search(nextI, nextJ);
        if (found !== undefined) return [ref.text, ...found];
      }
    }
    failed.add(key);
    return undefined;
  };
  const found = search(0, 0);
  return found === undefined ? different : { equal: true, refs: found };
}
