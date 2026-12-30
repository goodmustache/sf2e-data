// SPDX-License-Identifier: Apache-2.0
// Finds an entry's part of a page and joins its further pages (AON-005).
import { normalizeLabel } from "./normalize.ts";
import type {
  BookItem,
  Heading,
  PageModel,
  PageUrl,
  Segment,
} from "./types.ts";

export type Located = {
  segments: Segment[];
  heading: Heading;
  notes: string[];
};

const isBackground = (text: string | undefined): boolean =>
  text?.toLowerCase() === "background";

/**
 * One part for each heading that has the entry's name; empty when the page is the wrong one.
 *
 * With `as`, one heading must have that name, and a heading with the entry's own name gives a part too. Each heading with the `as` name gets the entry's name, since `compareItem` doesn't know of `as`, and a note names both. A part with the entry's own name has a note with the other name. Its text, level, type, actions and `rest` stay the page's, and so does `model`.
 */
export function locate(
  model: PageModel,
  item: BookItem,
  as?: string,
): Located[] {
  const itemName = normalizeLabel(item.name);
  const wanted = as === undefined ? itemName : normalizeLabel(as);
  const background =
    isBackground(item.entryType) || model.url.key.startsWith("backgrounds/");
  const hasName = (heading: Heading, expected: string): boolean => {
    const name = normalizeLabel(heading.name);
    if (name === expected) return name !== "";
    const base = (text: string): string => text.replace(/ background$/, "");
    return (
      (background || isBackground(heading.type)) &&
      base(name) === base(expected)
    );
  };
  const named = model.segments.find(
    ({ heading }) => heading !== undefined && hasName(heading, wanted),
  )?.heading;
  if (named === undefined) return [];
  const renamed = as !== undefined && wanted !== itemName;
  const rename = (segment: Segment): Segment =>
    renamed && segment.heading !== undefined && hasName(segment.heading, wanted)
      ? { ...segment, heading: { ...segment.heading, name: item.name } }
      : segment;
  const children = new Map(
    item.children.map(({ name }) => [normalizeLabel(name), name]),
  );
  children.delete(wanted);
  children.delete(itemName);

  return model.segments.flatMap(({ heading }, start) => {
    if (heading === undefined) return [];
    const isRenamed = renamed && hasName(heading, wanted);
    if (!isRenamed && !hasName(heading, itemName)) return [];
    const segments: Segment[] = [];
    const notes: string[] = [];
    if (isRenamed)
      notes.push(`the page names "${item.name}" "${heading.name}"`);
    else if (renamed)
      notes.push(`"${named.name}" on the page has the name given in \`as\``);
    /** The level of the child entry's heading, while inside one. */
    let childDepth: number | undefined;
    for (const segment of model.segments.slice(start)) {
      const inner = segment.heading;
      if (inner !== undefined && inner !== heading) {
        if (inner.depth <= heading.depth) break;
        if (childDepth !== undefined && inner.depth <= childDepth)
          childDepth = undefined;
        const child = children.get(normalizeLabel(inner.name));
        if (child !== undefined) {
          childDepth ??= inner.depth;
          notes.push(`"${child}" on the page is an entry of its own`);
        }
      }
      if (childDepth === undefined) segments.push(rename(segment));
    }
    const name = isRenamed ? item.name : heading.name;
    return [{ segments, heading: { ...heading, name }, notes }];
  });
}

/** The names on the page, for the `wrong-page` message. */
export function pageNames(model: PageModel): string[] {
  return [
    ...new Set(
      model.segments.flatMap(({ heading }) =>
        heading === undefined ? [] : [heading.name],
      ),
    ),
  ];
}

const lettersOf = (text: string): string =>
  normalizeLabel(text).replaceAll(/[^\p{L}\p{N}]/gu, "");

/** The name in the page's address, without its id. */
const slugOf = ({ key }: PageUrl): string =>
  lettersOf((key.split("/")[1] ?? "").replace(/^\d+-/, ""));

/** Puts a page's headings below one of `depth`. */
function below(segments: Segment[], depth: number): Segment[] {
  const depths = segments.flatMap(({ heading }) => heading?.depth ?? []);
  const shift = Math.max(0, depth + 1 - Math.min(...depths));
  return segments.map((segment) =>
    segment.heading === undefined
      ? segment
      : {
          ...segment,
          heading: {
            ...segment.heading,
            depth: segment.heading.depth + shift,
          },
        },
  );
}

/** Puts the segments of each page in the place of the placeholder that names it; `unused` holds the pages that none names. */
export function fillPlaceholders(
  segments: Segment[],
  pages: PageModel[],
  children: BookItem["children"],
): { segments: Segment[]; notes: string[]; unused: PageUrl[] } {
  const byKey = new Map(pages.map((page) => [page.url.key, page]));
  const named = new Set<string>();
  const notes: string[] = [];

  /** `around` holds the pages that the segments are inside of. */
  const fill = (
    list: Segment[],
    start: number,
    around: readonly string[],
  ): Segment[] => {
    let depth = start;
    return list.flatMap((segment) => {
      depth = segment.heading?.depth ?? depth;
      const { action } = segment;
      if (action === undefined) return [segment];
      named.add(action.key);
      const page = byKey.get(action.key);
      const title = page?.segments.find(({ heading }) => heading !== undefined);
      const child = children.find(
        ({ name }) =>
          lettersOf(name) === slugOf(action) ||
          (title?.heading !== undefined &&
            normalizeLabel(name) === normalizeLabel(title.heading.name)),
      );
      if (child !== undefined) {
        notes.push(`the action "${child.name}" is an entry of its own`);
        return [];
      }
      if (page === undefined || around.includes(action.key)) return [segment];
      return fill(below(page.segments, depth), depth, [...around, action.key]);
    });
  };

  const filled = fill(segments, 0, []);
  const unused = pages
    .map(({ url }) => url)
    .filter(({ key }) => !named.has(key));
  return { segments: filled, notes, unused };
}
