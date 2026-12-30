// SPDX-License-Identifier: Apache-2.0
// Turns a page into ordered segments (AON-004).
import { AON_ORIGIN } from "./pairs.ts";
import {
  type CachedPage,
  type Heading,
  type PageModel,
  type PageUrl,
  type Segment,
  SORTABLE_LABELS,
  UNCLEAR_TABLE,
} from "./types.ts";

type Element = {
  tag: string;
  classes: ReadonlySet<string>;
  attributes: ReadonlyMap<string, string>;
  children: Child[];
};
type Child = Element | string;

// ---------------------------------------------------------------------------
// HTML to a tree

/** The named references for U+00A0 to U+00FF, in order. */
const LATIN_1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const NAMED_REFERENCES: ReadonlyMap<string, string> = new Map([
  ...LATIN_1.split(" ").map((name, index): [string, string] => [
    name,
    String.fromCodePoint(0xa0 + index),
  ]),
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["ndash", "\u2013"],
  ["mdash", "\u2014"],
  ["hellip", "\u2026"],
  ["lsquo", "\u2018"],
  ["rsquo", "\u2019"],
  ["sbquo", "\u201a"],
  ["ldquo", "\u201c"],
  ["rdquo", "\u201d"],
  ["bdquo", "\u201e"],
  ["lsaquo", "\u2039"],
  ["rsaquo", "\u203a"],
  ["bull", "\u2022"],
  ["dagger", "\u2020"],
  ["Dagger", "\u2021"],
  ["permil", "\u2030"],
  ["prime", "\u2032"],
  ["Prime", "\u2033"],
  ["frasl", "\u2044"],
  ["minus", "\u2212"],
  ["infin", "\u221e"],
  ["ne", "\u2260"],
  ["le", "\u2264"],
  ["ge", "\u2265"],
  ["larr", "\u2190"],
  ["rarr", "\u2192"],
  ["trade", "\u2122"],
  ["euro", "\u20ac"],
  ["OElig", "\u0152"],
  ["oelig", "\u0153"],
  ["ensp", "\u2002"],
  ["emsp", "\u2003"],
  ["thinsp", "\u2009"],
  ["zwnj", "\u200c"],
  ["zwj", "\u200d"],
]);

function characterOf(code: number): string | undefined {
  // HTML reads these as Windows-1252, where most are quotes and dashes.
  if (code >= 0x80 && code <= 0x9f)
    return new TextDecoder("windows-1252").decode(Uint8Array.of(code));
  const valid =
    code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return valid ? String.fromCodePoint(code) : undefined;
}

/** Decodes character references once; one that it doesn't know stays as it is. */
const decode = (text: string): string =>
  text.replaceAll(
    /&(?:#x([\da-f]+)|#(\d+)|([a-z][\da-z]*));/gi,
    (whole, hex?: string, decimal?: string, name?: string) => {
      if (name !== undefined) return NAMED_REFERENCES.get(name) ?? whole;
      const code =
        hex === undefined
          ? Number.parseInt(decimal ?? "", 10)
          : Number.parseInt(hex, 16);
      return characterOf(code) ?? whole;
    },
  );

const HEADING_TAG = /^h[1-6]$/;
const BLOCK_TAGS: ReadonlySet<string> = new Set(
  "address article aside blockquote caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main menu nav ol p pre search section summary table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);

const element = (tag: string, children: Child[] = []): Element => ({
  tag,
  classes: new Set(),
  attributes: new Map(),
  children,
});

/** The open tags that a tag closes, up to the nearest open tag in the second list. */
function closedBy(tag: string): [string[], string[]] {
  switch (tag) {
    case "li": {
      return [["li"], ["ul", "ol", "menu"]];
    }
    case "dt":
    case "dd": {
      return [["dt", "dd"], ["dl"]];
    }
    case "td":
    case "th": {
      return [
        ["td", "th"],
        ["tr", "table"],
      ];
    }
    case "tr": {
      return [["tr"], ["table"]];
    }
    case "thead":
    case "tbody":
    case "tfoot": {
      return [["thead", "tbody", "tfoot", "tr"], ["table"]];
    }
    default: {
      return [[], []];
    }
  }
}

function treeOf(html: string): Element {
  const root = element("");
  const open = [root];
  const top = (): Element => open.at(-1) ?? root;
  const close = (tags: string[], limits: string[]): void => {
    let index = open.length - 1;
    while (index > 0 && !limits.includes(open[index]?.tag ?? "")) {
      if (tags.includes(open[index]?.tag ?? "")) open.length = index;
      index -= 1;
    }
  };
  let pending = "";
  new HTMLRewriter()
    .on("*", {
      element(found) {
        const tag = found.tagName.toLowerCase();
        if (BLOCK_TAGS.has(tag)) close(["p"], ["table", "td", "th", "caption"]);
        close(...closedBy(tag));
        const attributes = new Map(
          Array.from(found.attributes, ([name, value]): [string, string] => [
            name,
            decode(value),
          ]),
        );
        const added: Element = {
          tag,
          classes: new Set((attributes.get("class") ?? "").split(/\s+/)),
          attributes,
          children: [],
        };
        top().children.push(added);
        if (!found.canHaveContent) return;
        open.push(added);
        found.onEndTag(() => {
          const index = open.indexOf(added);
          if (index > 0) open.length = index;
        });
      },
    })
    .onDocument({
      text(chunk) {
        pending += chunk.text;
        if (!chunk.lastInTextNode) return;
        if (pending !== "") top().children.push(decode(pending));
        pending = "";
      },
    })
    .transform(html);
  return root;
}

function find(
  children: readonly Child[],
  test: (candidate: Element) => boolean,
): Element | undefined {
  for (const child of children) {
    if (typeof child === "string") continue;
    const found = test(child) ? child : find(child.children, test);
    if (found !== undefined) return found;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// What the markup means

const FIELD_LABELS: ReadonlySet<string> = new Set(
  [
    ...SORTABLE_LABELS,
    "Effect",
    "Special",
    "Heightened",
    "Damage",
    // Armor prints it outside its lists of statistics.
    "Upgrades",
    "Critical Success",
    "Success",
    "Failure",
    "Critical Failure",
  ].map((label) => label.toLowerCase()),
);
const LATER_SCORES: ReadonlySet<string> = new Set([
  "Dex",
  "Con",
  "Int",
  "Wis",
  "Cha",
]);

const squash = (text: string): string => text.replaceAll(/\s+/g, " ").trim();
const labelOf = (text: string): string => squash(text).replace(/\s*:$/, "");
const isField = (label: string): boolean =>
  FIELD_LABELS.has(label.toLowerCase()) || /^heightened \(.*\)$/i.test(label);

const hasClass = (child: Child, name: string): boolean =>
  typeof child !== "string" && child.classes.has(name);
const isBold = ({ tag }: Element): boolean => tag === "b" || tag === "strong";
const isIcon = (child: Child): boolean =>
  typeof child !== "string" &&
  (child.classes.has("action") || child.tag === "img");
const isPlaceholder = (child: Child): boolean =>
  hasClass(child, "template-build-action");
const isBlank = (child: Child): boolean =>
  typeof child === "string" && child.trim() === "";

/** The marked text of a superscript or subscript, so that a power isn't read as a digit. */
function raised({ tag }: Element, inner: string): string {
  if (tag !== "sup" && tag !== "sub") return inner;
  if (squash(inner) === "" || /^\s*(?:st|nd|rd|th)\s*$/i.test(inner))
    return inner;
  return `${tag === "sup" ? "^" : "_"}${inner}`;
}

/** The separator that AoN's style sheet draws between the element's children. */
function separatorOf({ classes }: Element): "," | ";" | undefined {
  if (classes.has("semicolon-delimited-list")) return ";";
  return classes.has("comma-delimited-list") ? "," : undefined;
}

// Around an icon or a casting time in a heading's text, to tell it from a printed bracket.
const ICON_START = "\u{e000}";
const ICON_END = "\u{e001}";

function iconName(icon: Element): string {
  const isImage = icon.tag === "img";
  const text = isImage
    ? (icon.attributes.get("alt") ?? "")
    : plainText(icon.children);
  const printed = squash(text)
    .replaceAll(/^\[|\]$/g, "")
    .trim();
  if (printed !== "") return printed;
  // An image's other attributes aren't printed text, but the image may hold some.
  if (isImage) return "image without text";
  const title =
    icon.attributes.get("title") ?? icon.attributes.get("aria-label") ?? "";
  // A name that no book uses, so a lost icon is a difference.
  return squash(title).toLowerCase().replaceAll(" ", "-") || "unknown-action";
}

type TextOptions = {
  /** Marks icons with `ICON_START` and `ICON_END` instead of brackets. */
  mark?: boolean;
  /** Called with the elements inside that make their own output. */
  aside?: (found: Element) => void;
};

/** The text of some children, with a space at each line break and drawn separators added. */
function plainText(
  children: readonly Child[],
  options: TextOptions = {},
): string {
  return children.map((child) => textOf(child, options)).join("");
}

function textOf(child: Child, options: TextOptions): string {
  if (typeof child === "string") return child;
  if (isDropped(child)) return "";
  if (isClarification(child) || isPlaceholder(child)) {
    options.aside?.(child);
    return " ";
  }
  if (isIcon(child)) {
    const name = iconName(child);
    return options.mark ? `${ICON_START}${name}${ICON_END}` : `[${name}]`;
  }
  if (child.tag === "br" || child.tag === "hr") return " ";
  const separator = separatorOf(child);
  const inner = raised(
    child,
    separator === undefined
      ? plainText(child.children, options)
      : delimitedText(child, separator, options),
  );
  if (options.mark && child.classes.has("header-action"))
    return inner.includes(ICON_START) || squash(inner) === ""
      ? inner
      : ` ${ICON_START}${squash(inner)}${ICON_END} `;
  return BLOCK_TAGS.has(child.tag) || child.classes.has("feature-level")
    ? ` ${inner} `
    : inner;
}

function delimitedText(
  list: Element,
  separator: string,
  options: TextOptions,
): string {
  const separated = separatedChildren(list.children);
  return list.children
    .map((child) => {
      const text = textOf(child, options);
      return separated.has(child) ? `${text.trimEnd()}${separator} ` : text;
    })
    .join("");
}

/** The children of a delimited list that a separator follows. */
function separatedChildren(children: readonly Child[]): ReadonlySet<Child> {
  const filled = children.filter(
    (child) => typeof child !== "string" && squash(textOf(child, {})) !== "",
  );
  return new Set(filled.slice(0, -1));
}

const boldTextOf = (bold: Element | undefined): string =>
  bold === undefined ? "" : plainText(bold.children);

/** The bold text that a child starts with. */
function leadingBold(child: Child): Element | undefined {
  if (typeof child === "string" || isDropped(child)) return undefined;
  if (isBold(child)) return child;
  const first = child.children.find((part) => squash(textOf(part, {})) !== "");
  return first === undefined ? undefined : leadingBold(first);
}

// ---------------------------------------------------------------------------
// AoN's additions, which no book has. Each is left out only in the shape that
// AoN gives it; in any other shape its text stays and shows as a difference.

/** True when nothing inside ends a segment or makes its own output. */
const isInline = ({ children }: Element): boolean =>
  find(
    children,
    (inner) => BLOCK_TAGS.has(inner.tag) || isPlaceholder(inner),
  ) === undefined;

const LINK_WRAPPERS: ReadonlySet<string> = new Set([
  "div",
  "span",
  "p",
  "br",
  "hr",
]);

/** True for links to pages below `path` and the separators between them. */
const isOnlyLinks = (children: readonly Child[], path = ""): boolean =>
  children.every((child) => {
    if (typeof child === "string") return /^[\s,;|]*$/.test(child);
    if (child.tag === "a")
      return (
        isInline(child) && (child.attributes.get("href") ?? "").startsWith(path)
      );
    return (
      LINK_WRAPPERS.has(child.tag) &&
      !isPlaceholder(child) &&
      isOnlyLinks(child.children, path)
    );
  });

/** The children after a bold text that starts the element, when it is `label`. */
function afterLabel(
  { children }: Element,
  label: RegExp,
): readonly Child[] | undefined {
  const [first, ...rest] = children.filter((child) => !isBlank(child));
  return first !== undefined &&
    typeof first !== "string" &&
    isBold(first) &&
    isInline(first) &&
    label.test(labelOf(plainText(first.children)))
    ? rest
    : undefined;
}

function isTraitDefinition(child: Child): boolean {
  if (typeof child === "string") return child.trim() === "";
  if (child.tag === "h2")
    return isInline(child) && squash(plainText(child.children)) === "Traits";
  return (
    child.classes.has("trait-text-item") &&
    child.children.every(
      (part) =>
        isBlank(part) ||
        hasClass(part, "trait-text-name") ||
        hasClass(part, "trait-text-description"),
    ) &&
    find(
      child.children,
      (inner) =>
        HEADING_TAG.test(inner.tag) || hasClass(inner, "clarification"),
    ) === undefined
  );
}

/** The label with difficulties and skills: another bold text would be the entry's own. */
function isRecallKnowledge(found: Element): boolean {
  const rest = afterLabel(found, /^recall knowledge$/i);
  if (rest === undefined) return false;
  const skills: Child[] = [];
  const wordsOf = (children: readonly Child[]): string =>
    children
      .map((child) => {
        if (typeof child === "string") return child;
        if (child.classes.has("comma-delimited-list")) {
          skills.push(...child.children);
          return "";
        }
        // Any other markup gives a word that the pattern below refuses.
        return child.tag === "span" && !isPlaceholder(child)
          ? `${wordsOf(child.children)} `
          : child.tag;
      })
      .join("");
  return (
    /^DC(?: \d+)+(?: \u2022)?$/.test(squash(wordsOf(rest))) &&
    skills.every((skill) => isBlank(skill) || isSkill(skill))
  );
}

/** True for a capitalized skill such as "Arcana" or "Planar Lore (Arcana)". */
const isSkill = (child: Child): boolean =>
  typeof child !== "string" &&
  isInline(child) &&
  /^\p{Lu}[\p{L}'\u2019-]*(?: \p{Lu}[\p{L}'\u2019-]*){0,3}(?: \([^().:]+\))?$/u.test(
    squash(plainText(child.children)),
  );

// The values for the page's elite and weak buttons.
const ELITE_VALUE =
  /^(?:Elite|\(\+\d+ damage to cantrips, \+\d+ damage to other spells\))$/;
const WEAK_VALUE =
  /^(?:Weak|\([-\u2212\u2013]\d+ damage to cantrips, [-\u2212\u2013]\d+ damage to other spells\))$/;

/** True for an element without markup inside, whose whole text fits. */
const holdsOnly = ({ children }: Element, text: RegExp): boolean =>
  children.every((child) => typeof child === "string") &&
  text.test(squash(children.join("")));

function isFamily({ children }: Element): boolean {
  const [family, ...others] = children.filter((child) => !isBlank(child));
  if (family === undefined || typeof family === "string") return false;
  const title = family.children.find((child) => !isBlank(child));
  return (
    others.length === 0 &&
    family.classes.has("creature") &&
    title !== undefined &&
    typeof title !== "string" &&
    HEADING_TAG.test(title.tag) &&
    /^All Creatures in "/.test(squash(plainText(title.children))) &&
    find(
      family.children,
      (inner) => isPlaceholder(inner) || hasClass(inner, "clarification"),
    ) === undefined
  );
}

/** True for the links to the previous and next rule, each alone on its side with its mark and a name. */
function isSiblingNavigation({ children }: Element): boolean {
  return children.every((side) => {
    if (isBlank(side)) return true;
    if (typeof side === "string" || side.tag !== "div") return false;
    const mark = hasClass(side, "sibling-navigation-previous")
      ? /^<< [^<>]+$/
      : hasClass(side, "sibling-navigation-next")
        ? /^[^<>]+ >>$/
        : undefined;
    const [link, ...others] = side.children.filter((child) => !isBlank(child));
    if (mark === undefined || others.length > 0) return false;
    return (
      link === undefined ||
      (typeof link !== "string" &&
        link.tag === "a" &&
        /^\/rules\/[^/]+$/.test(link.attributes.get("href") ?? "") &&
        holdsOnly(link, mark))
    );
  });
}

/** For each class of an addition, its tag and the shape of its content. */
const ADDITIONS: readonly [string, string, (found: Element) => boolean][] = [
  ["agreement-banner-wrapper", "div", ({ children }) => isOnlyLinks(children)],
  ["page-navigation-wrapper", "div", ({ children }) => isOnlyLinks(children)],
  ["sibling-navigation", "div", isSiblingNavigation],
  ["creature-elite-weak-links", "p", ({ children }) => isOnlyLinks(children)],
  ["image-mappings", "div", ({ children }) => isOnlyLinks(children)],
  [
    "sources",
    "div",
    (found) => isOnlyLinks(afterLabel(found, /^sources?$/i) ?? ["none"]),
  ],
  [
    "trait-text-list",
    "div",
    ({ children }) => children.every(isTraitDefinition),
  ],
  ["creature-recall-knowledge", "div", isRecallKnowledge],
  [
    "adjustable-stat-message",
    "span",
    (found) =>
      (found.classes.has("is-elite") && holdsOnly(found, ELITE_VALUE)) ||
      (found.classes.has("is-weak") && holdsOnly(found, WEAK_VALUE)),
  ],
  ["creature-family", "div", isFamily],
  [
    "sfs",
    "span",
    (found) =>
      /^(?:\[(?:SFS [^\]]*|image without text)\])?$/.test(
        squash(plainText(found.children)),
      ) && isInline(found),
  ],
];

const isDropped = (found: Element): boolean =>
  found.tag === "script" ||
  found.tag === "style" ||
  ADDITIONS.some(
    ([name, tag, fits]) =>
      found.classes.has(name) && found.tag === tag && fits(found),
  );

function isClarification({ tag, classes, children }: Element): boolean {
  if (tag !== "details" || !classes.has("clarification")) return false;
  const first = children.find((child) => !isBlank(child));
  return (
    first !== undefined &&
    typeof first !== "string" &&
    first.tag === "summary" &&
    find(children, (inner) => HEADING_TAG.test(inner.tag)) === undefined
  );
}

/** True for the whole line "Archetypes" with its links, or "Vehicle Type" with its one or two words. */
function isAddedLine(child: Child): boolean {
  if (typeof child === "string" || child.tag !== "div") return false;
  const links = afterLabel(child, /^archetypes$/i);
  if (links !== undefined)
    return links.length > 0 && isOnlyLinks(links, "/archetypes/");
  return (
    isInline(child) &&
    /^\p{L}+(?: \p{L}+)?$/u.test(
      squash(plainText(afterLabel(child, /^vehicle type$/i) ?? [])),
    )
  );
}

/** For a page's section, the label of a line that AoN adds and the path of the pages that it links to. */
const LINK_LINES: ReadonlyMap<string, { label: RegExp; path: RegExp }> =
  new Map([
    ["actions", { label: /^Skill$/, path: /^\/skills\/[^/]+$/ }],
    ["spells", { label: /^Deities$/, path: /^\/deities\/[^/]+$/ }],
  ]);

/** True for a whole line of the page's section that holds its label and linked names with commas between. */
function isLinkLine(child: Child, section: string): boolean {
  const line = LINK_LINES.get(section);
  if (line === undefined || typeof child === "string" || child.tag !== "div")
    return false;
  const label = child.children.find((part) => !isBlank(part));
  const names = afterLabel(child, line.label) ?? [];
  return (
    typeof label === "object" &&
    label.tag === "strong" &&
    names.length % 2 === 1 &&
    names.every((part, index) => {
      if (index % 2 === 1)
        return typeof part === "string" && part.trim() === ",";
      return (
        typeof part !== "string" &&
        part.tag === "a" &&
        line.path.test(part.attributes.get("href") ?? "") &&
        holdsOnly(part, /^\p{L}[\p{L}' \u2019-]*$/u)
      );
    })
  );
}

/** Where the links after a heading "Feats Requiring …" end, when they fill the line. */
function endOfFeatLinks(
  children: readonly Child[],
  index: number,
): number | undefined {
  const heading = children[index] ?? "";
  if (
    typeof heading === "string" ||
    !HEADING_TAG.test(heading.tag) ||
    !isInline(heading) ||
    !/^feats requiring .*(?:\u2026|\.\.\.)$/i.test(
      squash(plainText(heading.children)),
    )
  )
    return undefined;
  let end = index + 1;
  let links = 0;
  for (const child of children.slice(end)) {
    if (typeof child !== "string" && BLOCK_TAGS.has(child.tag)) break;
    if (!isOnlyLinks([child], "/feats/")) return undefined;
    if (typeof child !== "string" && child.tag === "a") links += 1;
    end += 1;
  }
  return links > 0 ? end : undefined;
}

/** Where a weapon's "Critical Specialization Effects" end: a source, an introduction and the line of one of `groups`. */
function endOfEffects(
  children: readonly Child[],
  index: number,
  groups: readonly string[],
): number | undefined {
  const heading = children[index] ?? "";
  if (
    typeof heading === "string" ||
    heading.tag !== "h2" ||
    !isInline(heading) ||
    !/^critical specialization effects$/i.test(
      squash(plainText(heading.children)),
    )
  )
    return undefined;
  const parts: Element[] = [];
  let end = index + 1;
  for (const child of children.slice(end)) {
    if (parts.length === 3) break;
    end += 1;
    if (isBlank(child)) continue;
    if (typeof child === "string") return undefined;
    parts.push(child);
  }
  const [source, introduction, effect] = parts;
  const fits =
    source !== undefined &&
    source.classes.has("sources") &&
    isDropped(source) &&
    introduction !== undefined &&
    introduction.classes.has("page-header-description") &&
    isInline(introduction) &&
    effect !== undefined &&
    effect.tag === "div" &&
    isInline(effect) &&
    groups.includes(labelOf(boldTextOf(leadingBold(effect))).toLowerCase());
  return fits ? end : undefined;
}

function placeholderOf(found: Element): Segment {
  const url = found.attributes.get("data-url") ?? "";
  const path = url.replace(/[?#].*$/s, "");
  if (!/^\/[\w-]+\/\d+-[\w-]+(?:\/[\w-]+)?$/.test(path))
    return { kind: "placeholder", text: url || "no address" };
  const action: PageUrl = { href: `${AON_ORIGIN}${path}`, key: path.slice(1) };
  return { kind: "placeholder", text: action.key, action };
}

const ACTIONS =
  /\u{e000}[^\u{e001}]*\u{e001}(?:\s*(?:to|or|and|,)\s*\u{e000}[^\u{e001}]*\u{e001})*/u;

/** Splits "Spell 8" or "Item 2+"; text that fits neither is `rest`. */
function levelOf(text: string): Pick<Heading, "type" | "level" | "rest"> {
  if (text === "") return {};
  const [, type = "", level] =
    /^(\D*?)\s*([-\u2013\u2212]?\d+\+?)?$/u.exec(text) ?? [];
  if (type === "" && level === undefined) return { rest: text };
  return {
    ...(type !== "" && type.toLowerCase() !== "level" && { type }),
    ...(level !== undefined && { level }),
  };
}

function headingOf(
  children: readonly Child[],
  depth: number,
  options: TextOptions,
): Heading {
  const levels: string[] = [];
  const without = (child: Child): Child[] => {
    if (typeof child === "string") return [child];
    if (isDropped(child)) return [];
    if (!child.classes.has("feature-level"))
      return [{ ...child, children: child.children.flatMap(without) }];
    levels.push(squash(plainText(child.children, options)));
    return [" "];
  };
  const printed = plainText(children.flatMap(without), {
    ...options,
    mark: true,
  });
  const found = ACTIONS.exec(printed);
  const before = squash(printed.slice(0, found?.index));
  const after =
    found === null ? "" : squash(printed.slice(found.index + found[0].length));
  const [level = "", ...moreLevels] = levels.filter((text) => text !== "");
  const { rest, ...typeAndLevel } = levelOf(level);
  const [name, ...others] = [before, after, rest ?? "", ...moreLevels].filter(
    (part) => part !== "",
  );
  return {
    name: name ?? "",
    ...typeAndLevel,
    actions: squash((found?.[0] ?? "").replaceAll(/[\u{e000}\u{e001}]/gu, "")),
    ...(others.length > 0 && { rest: others.join(" ") }),
    depth,
  };
}

// ---------------------------------------------------------------------------
// The tree to segments

/** The segment being read. */
type Draft = {
  kind: "ability" | "field" | "paragraph" | "list-item";
  text: string;
  /** The bold text that it starts with. */
  label: string;
  /** The separator that its text ends in, when the style sheet draws it. */
  drawn: string;
};

/** A table cell with the number of columns and rows that it covers. */
type Cell = { text: string; isHeader: boolean; columns: number; rows: number };
type Row = {
  own: Cell[];
  /** The `thead`, `tbody`, `tfoot` or table around it. */
  group: Element;
  /** Placeholders found in the row, which follow it. */
  asides: Segment[];
  /** The text in each column, that of a cell from an earlier row included. */
  cells: string[];
};

/** True when one of the tags stands inside, outside a further table. */
const holds = ({ tag, children }: Element, tags: readonly string[]): boolean =>
  tag !== "table" &&
  children.some(
    (child) =>
      typeof child !== "string" &&
      (tags.includes(child.tag) || holds(child, tags)),
  );

/** The number in a cell's `colspan` or `rowspan`; `NaN` when it isn't clear. */
function spanOf({ attributes }: Element, name: string): number {
  const value = (attributes.get(name) ?? "1").trim();
  return /^[1-9]\d{0,2}$/.test(value) ? Number(value) : Number.NaN;
}

/** True for one cell that covers every column, such as a title between rows. */
const spansTable = ({ own, cells }: Row, width: number): boolean =>
  own.length === 1 &&
  cells.length > 1 &&
  cells.length >= width &&
  own[0]?.columns === cells.length;

/** Puts each cell in its columns. `isClear` is false when a cell's column isn't certain. */
function gridOf(rows: readonly Row[]): {
  /** The row that names the columns. */
  heading: Row | undefined;
  headers: Row[];
  isClear: boolean;
} {
  let isClear = true;
  /** For each column, the cell from an earlier row and the rows that it still covers. */
  let covering: ({ text: string; rows: number } | undefined)[] = [];
  let group: Element | undefined;
  for (const row of rows) {
    if (row.group !== group) covering = [];
    group = row.group;
    const cells: (string | undefined)[] = covering.map((cell) => cell?.text);
    const next = covering.map((cell) =>
      cell !== undefined && cell.rows > 1
        ? { ...cell, rows: cell.rows - 1 }
        : undefined,
    );
    let column = 0;
    for (const { text, columns, rows: down } of row.own) {
      if (Number.isNaN(columns) || Number.isNaN(down)) isClear = false;
      while (cells[column] !== undefined) column += 1;
      for (const end = column + (columns || 1); column < end; column += 1) {
        if (cells[column] !== undefined) isClear = false;
        cells[column] = text;
        next[column] = down > 1 ? { text, rows: down - 1 } : undefined;
      }
    }
    row.cells = Array.from(cells, (cell) => cell ?? "");
    covering = next;
  }
  const filled = rows.filter(({ cells }) => cells.some((cell) => cell !== ""));
  const hasHead = filled.some((row) => row.group.tag === "thead");
  const hasOnlyHeaders = ({ own }: Row): boolean =>
    own.length > 0 && own.every(({ isHeader }) => isHeader);
  const isHead = (row: Row): boolean =>
    hasHead ? row.group.tag === "thead" : hasOnlyHeaders(row);
  const start = filled.findIndex((row) => !isHead(row));
  const headers = start < 0 ? filled : filled.slice(0, start);
  const body = start < 0 ? [] : filled.slice(start);
  const heading = body.length === 0 ? undefined : headers.at(-1);
  const width = heading?.cells.length ?? 0;
  // A second heading row further down gives the columns below it other names.
  if (
    body.some(
      (row) => (isHead(row) || hasOnlyHeaders(row)) && row.own.length > 1,
    )
  )
    isClear = false;
  if (
    width > 0 &&
    body.some(
      (row) =>
        row.group.tag !== "tfoot" &&
        row.cells.length > width &&
        !spansTable(row, width),
    )
  )
    isClear = false;
  return { heading, headers, isClear };
}

class Reader {
  readonly segments: Segment[] = [];
  readonly clarifications: string[] = [];
  #draft: Draft | undefined;
  /** Placeholders found inside the text of a segment, which follow it. */
  #asides: Segment[] = [];
  #textKind: "paragraph" | "list-item" = "paragraph";
  /** Something was left out after the draft's last text. */
  #gap = false;
  #listDepth = 0;
  #listHasFields = false;
  /** The bold texts that start a child of a delimited list. */
  readonly #childLabels = new Set<Element>();
  #headings: Heading[] = [];
  /** The page has no heading yet, so an action's name is one. */
  #needsHeading: boolean;
  /** The section of the page's key, such as "actions". */
  readonly #section: string;

  readonly #aside = (found: Element): void => {
    if (isPlaceholder(found)) this.#asides.push(placeholderOf(found));
    else this.#clarification(found);
  };

  constructor(needsHeading: boolean, section: string) {
    this.#needsHeading = needsHeading;
    this.#section = section;
  }

  #emit(segment: Segment): void {
    this.segments.push(segment, ...this.#asides);
    this.#asides = [];
  }

  /** Ends the draft. */
  flush(): void {
    const draft = this.#draft;
    this.#draft = undefined;
    this.#gap = false;
    if (draft !== undefined) this.#finish(draft);
    const asides = this.#asides;
    this.#asides = [];
    for (const aside of asides) this.#emit(aside);
  }

  #finish(draft: Draft): void {
    const { kind, drawn } = draft;
    const label = labelOf(draft.label);
    let text = squash(draft.text);
    if (label === "") {
      if (text !== "") this.#emit({ kind, text });
      return;
    }
    const printed = squash(draft.label);
    const value = text.slice(printed.length).trim();
    const bare = (drawn === "" ? value : value.slice(0, -drawn.length)).trim();
    if (kind !== "field") {
      this.#emit({ kind, text });
      return;
    }
    text = `${printed}${/^[,;:.)]/.test(value) ? "" : " "}${value}`.trim();
    this.#emit({
      kind,
      text,
      field: { label, value: bare.replace(/^:\s*/, "") },
    });
  }

  /** Adds a trait to the entry's traits, or starts them. */
  #addTrait(trait: string): void {
    const index = this.segments.findLastIndex(
      ({ kind }) => kind === "traits" || kind === "heading",
    );
    const last = this.segments[index];
    const known = last?.kind === "traits" ? (last.traits ?? []) : undefined;
    const traits = [...(known ?? []), trait];
    const segment: Segment = {
      kind: "traits",
      text: traits.join(", "),
      traits,
    };
    if (known === undefined) this.#emit(segment);
    else this.segments[index] = segment;
  }

  #append(text: string): void {
    const blank = text.trim() === "";
    if (this.#draft === undefined) {
      if (blank) return;
      this.#draft = { kind: this.#textKind, text: "", label: "", drawn: "" };
    }
    const draft = this.#draft;
    let added = text;
    if (this.#gap && !blank) {
      this.#gap = false;
      if (/^\s*[,;:.)]/.test(text)) {
        draft.text = draft.text.trimEnd();
        added = text.trimStart();
      }
    }
    draft.text += added;
    if (!blank) draft.drawn = "";
  }

  /** Adds a drawn separator to the draft, or to the last text since the segment `from`. */
  #separate(separator: string, from: number): void {
    const draft = this.#draft;
    if (draft !== undefined) {
      draft.text = `${draft.text.trimEnd()}${separator} `;
      draft.drawn = separator;
      return;
    }
    const index = this.segments.findLastIndex(({ kind }) =>
      ["ability", "field", "paragraph", "list-item"].includes(kind),
    );
    const last = this.segments[index];
    if (last === undefined || index < from) this.#append(separator);
    else this.segments[index] = { ...last, text: `${last.text}${separator}` };
  }

  #start(kind: "ability" | "field", label: string): void {
    this.flush();
    this.#draft = { kind, text: label, label, drawn: "" };
  }

  #bold(bold: Element): void {
    const text = plainText(bold.children, { aside: this.#aside });
    const label = labelOf(text);
    const draft = this.#draft;
    if (
      draft !== undefined &&
      draft.label.trim() === "Str" &&
      LATER_SCORES.has(label)
    ) {
      draft.text = `${draft.text.replace(/[\s,;]+$/, "")}, `;
      draft.drawn = "";
      this.#append(text);
      return;
    }
    // Bold punctuation or a bold icon names nothing.
    if (!/[\p{L}\p{N}]/u.test(text.replaceAll(/\[[^\]]*\]/g, ""))) {
      this.#append(text);
      return;
    }
    const field =
      this.#childLabels.has(bold) || label === "Str" || isField(label);
    this.#start(field ? "field" : "ability", text);
  }

  #clarification({ children }: Element): void {
    const text = squash(
      plainText(
        children.filter(
          (child) => typeof child === "string" || child.tag !== "summary",
        ),
        { aside: this.#aside },
      ),
    );
    this.clarifications.push(text || squash(plainText(children)));
  }

  #heading(children: readonly Child[], depth: number): void {
    this.flush();
    const text = squash(plainText(children));
    if (text === "") {
      plainText(children, { aside: this.#aside });
      this.flush();
      return;
    }
    const heading = headingOf(children, depth, { aside: this.#aside });
    this.#needsHeading = false;
    this.#headings = this.#headings.filter((above) => above.depth < depth);
    const [, base, grade] = /^(.+) \(([^()]+)\)$/.exec(heading.name) ?? [];
    const above = this.#headings.at(-1)?.name.toLowerCase();
    this.#headings.push(heading);
    this.#emit({
      kind: "heading",
      text,
      heading,
      ...(grade !== undefined && base?.toLowerCase() === above && { grade }),
    });
  }

  #traits(list: Element): void {
    this.flush();
    const traits = list.children
      .map((child) => squash(textOf(child, { aside: this.#aside })))
      .filter((trait) => trait !== "");
    if (traits.length > 0)
      this.#emit({ kind: "traits", text: traits.join(", "), traits });
    this.flush();
  }

  #table(table: Element): void {
    this.flush();
    const rows: Row[] = [];
    const read = (children: readonly Child[], group: Element): void => {
      for (const child of children) {
        if (typeof child !== "string" && child.tag === "tr")
          rows.push(this.#row(child, group));
        else if (typeof child !== "string" && holds(child, ["tr"]))
          read(
            child.children,
            /^t(?:head|body|foot)$/.test(child.tag) ? child : group,
          );
        else this.#walk(child);
      }
    };
    read(table.children, table);
    this.flush();
    const { heading, headers, isClear } = gridOf(rows);
    const columns = heading?.cells ?? [];
    for (const row of rows) {
      const own = row.own.map(({ text }) => text);
      const text = (isClear ? row.cells : own).join(" | ");
      this.#asides = row.asides;
      if (own.length === 0 || row.cells.every((cell) => cell === "")) {
        this.flush();
      } else if (!isClear) {
        // No book prints this, so the row is a difference.
        this.#emit({ kind: "paragraph", text: `${UNCLEAR_TABLE} ${text}` });
      } else if (row.group.tag === "tfoot") {
        this.#emit({ kind: "paragraph", text: squash(own.join(" ")) });
      } else if (row !== heading) {
        const isBody =
          !headers.includes(row) && !spansTable(row, columns.length);
        const cells = isBody ? row.cells : own;
        this.#emit({
          kind: "table-row",
          text: cells.join(" | "),
          row: { columns: isBody ? columns : [], cells },
        });
      } else {
        this.flush();
      }
    }
  }

  /** Reads a row's cells; any other text in it becomes segments of its own. */
  #row(row: Element, group: Element): Row {
    this.flush();
    const own: Cell[] = [];
    const others: Child[] = [];
    const read = (children: readonly Child[]): void => {
      for (const child of children) {
        if (typeof child !== "string" && /^t[dh]$/.test(child.tag))
          own.push({
            text: squash(plainText(child.children, { aside: this.#aside })),
            isHeader: child.tag === "th",
            columns: spanOf(child, "colspan"),
            rows: spanOf(child, "rowspan"),
          });
        else if (typeof child !== "string" && holds(child, ["td", "th"]))
          read(child.children);
        else others.push(child);
      }
    };
    read(row.children);
    const asides = this.#asides;
    this.#asides = [];
    this.walkAll(others);
    this.flush();
    return { own, group, asides, cells: [] };
  }

  #delimitedList(list: Element, separator: string): void {
    const children = list.children.filter((child) => !isAddedLine(child));
    const separated = separatedChildren(children);
    this.#listDepth += 1;
    for (const child of children) {
      const from = this.segments.length;
      const bold = leadingBold(child);
      if (bold !== undefined) {
        this.#childLabels.add(bold);
        this.#listHasFields = true;
      }
      this.#walk(child, true);
      if (separated.has(child)) this.#separate(separator, from);
    }
    this.#listDepth -= 1;
    if (this.#listDepth > 0) return;
    if (this.#listHasFields) this.flush();
    this.#listHasFields = false;
  }

  /** Reads the content of a delimited list's child; a block that holds its whole value ends no segment. */
  #listChild(children: readonly Child[]): void {
    const parts = children.filter((child) => !isBlank(child));
    const [first, second] = parts;
    const labelled =
      first !== undefined && typeof first !== "string" && isBold(first);
    const value = labelled ? second : first;
    if (
      value === undefined ||
      typeof value === "string" ||
      !/^(?:div|p)$/.test(value.tag) ||
      parts.length > (labelled ? 2 : 1)
    ) {
      this.walkAll(children);
      return;
    }
    if (labelled) this.#walk(first);
    this.#append(" ");
    this.#walk(value, true);
  }

  /** Reads a hazard's line "Complexity": the book prints Complex as a trait, and nothing for Simple. */
  #complexity(line: Element): boolean {
    const [value, ...others] = afterLabel(line, /^complexity$/i) ?? [];
    if (typeof value !== "string" || others.length > 0) return false;
    const word = squash(value).toLowerCase();
    if (word !== "simple" && word !== "complex") return false;
    this.flush();
    if (word === "complex") this.#addTrait("Complex");
    return true;
  }

  /** Reads an action's name with the icons that follow it as a heading, and returns how many children that took. */
  #actionName(children: readonly Child[], index: number): number {
    let end = index + 1;
    for (let next = end; next < children.length; next += 1) {
      const child = children[next] ?? "";
      const marked = textOf(child, { mark: true });
      if (!/^\s*(?:(?:to|or|and|,)\s*)?$/.test(marked.replace(ACTIONS, "")))
        break;
      if (marked.includes(ICON_START)) end = next + 1;
    }
    this.#heading(children.slice(index, end), 1);
    return end - index;
  }

  walkAll(children: readonly Child[], parent?: Element): void {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index] ?? "";
      if (this.#needsHeading && hasClass(child, "action-definition-name")) {
        index += this.#actionName(children, index) - 1;
        continue;
      }
      const end =
        endOfFeatLinks(children, index) ??
        (parent?.classes.has("weapon")
          ? endOfEffects(children, index, this.#groups())
          : undefined);
      if (
        end !== undefined ||
        isAddedLine(child) ||
        isLinkLine(child, this.#section)
      ) {
        this.flush();
        index = (end ?? index + 1) - 1;
        continue;
      }
      if (
        typeof child !== "string" &&
        child.tag === "div" &&
        parent?.classes.has("hazard") &&
        this.#complexity(child)
      )
        continue;
      this.#walk(child);
    }
  }

  /** The weapon groups that the page has named so far. */
  #groups(): string[] {
    return this.segments.flatMap(({ field }) =>
      field?.label === "Group" ? [field.value.toLowerCase()] : [],
    );
  }

  /** `inline` is set for a child of a delimited list, whose tags end no segment. */
  #walk(child: Child, inline = false): void {
    if (typeof child === "string") {
      this.#append(child);
      return;
    }
    const { tag, classes, children } = child;
    const separator = separatorOf(child);
    const isBlock =
      BLOCK_TAGS.has(tag) || classes.has("dos-entry") || isPlaceholder(child);
    const breaks =
      tag === "br" ||
      (isBlock && !inline && !(separator !== undefined && this.#listDepth > 0));
    if (isDropped(child)) {
      if (breaks) this.flush();
      else this.#gap = true;
    } else if (isClarification(child)) {
      this.flush();
      this.#clarification(child);
      this.flush();
    } else if (isPlaceholder(child)) {
      this.flush();
      this.#emit(placeholderOf(child));
      this.walkAll(children, child);
      this.flush();
    } else if (HEADING_TAG.test(tag)) {
      this.#heading(children, Number(tag.slice(1)));
    } else if (classes.has("traits") && tag === "ul") {
      this.#traits(child);
    } else if (tag === "table") {
      this.#table(child);
    } else if (isIcon(child) || tag === "sup" || tag === "sub") {
      this.#append(textOf(child, { aside: this.#aside }));
    } else if (classes.has("dos-name")) {
      this.#start("field", plainText(children, { aside: this.#aside }));
    } else if (isBold(child)) {
      this.#bold(child);
    } else {
      if (breaks) this.flush();
      const textKind = this.#textKind;
      if (tag === "li") this.#textKind = "list-item";
      if (separator !== undefined) this.#delimitedList(child, separator);
      else if (inline) this.#listChild(children);
      else this.walkAll(children, child);
      if (breaks) this.flush();
      this.#textKind = textKind;
    }
  }
}

/** Rejects a page without `<main>`. */
export async function parsePage(page: CachedPage): Promise<PageModel> {
  const main = find([treeOf(page.html)], ({ tag }) => tag === "main");
  if (main === undefined) throw new Error(`${page.url.key} has no <main>`);
  const heading = find(
    main.children.flatMap(function kept(child): Child[] {
      if (typeof child === "string" || isDropped(child)) return [];
      return [{ ...child, children: child.children.flatMap(kept) }];
    }),
    ({ tag }) => HEADING_TAG.test(tag),
  );
  const reader = new Reader(
    heading === undefined,
    page.url.key.replace(/\/.*$/, ""),
  );
  reader.walkAll(main.children, main);
  reader.flush();
  const { segments, clarifications } = reader;
  return { url: page.url, segments, clarifications };
}
